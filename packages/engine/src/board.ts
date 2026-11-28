import { RESOURCES, type PortType, type Terrain } from './types';
import { randInt, shuffle, type RngHolder } from './rng';

export interface Hex {
  id: number;
  /** Axial coordinates, pointy-top hexes. */
  q: number;
  r: number;
  terrain: Terrain;
  number: number | null;
  vertices: number[];
  edges: number[];
  neighbors: number[];
}

export interface Vertex {
  id: number;
  /** Axial coordinates multiplied by 3, so every corner is an integer point. */
  x: number;
  y: number;
  hexes: number[];
  edges: number[];
  adjacent: number[];
  port: PortType | null;
}

export interface Edge {
  id: number;
  vertices: [number, number];
  hexes: number[];
}

export interface Port {
  edge: number;
  type: PortType;
}

export interface Board {
  rows: number[];
  hexes: Hex[];
  vertices: Vertex[];
  edges: Edge[];
  ports: Port[];
}

/** Corner offsets of a hex in tripled axial coordinates, in clockwise order. */
const CORNERS: [number, number][] = [
  [2, -1],
  [1, 1],
  [-1, 2],
  [-2, 1],
  [-1, -1],
  [1, -2],
];

const HEX_DIRECTIONS: [number, number][] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

/** One of each number first, then a second of everything except 2 and 12. */
const NUMBER_ORDER = [6, 8, 5, 9, 4, 10, 3, 11, 2, 12, 6, 8, 5, 9, 4, 10, 3, 11];

const PORT_DENSITY = 0.3;

export function validateRows(rows: number[]): void {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 15) {
    throw new Error('Map needs between 1 and 15 rows');
  }
  rows.forEach((len, i) => {
    if (!Number.isInteger(len) || len < 1 || len > 15) throw new Error('Each map row needs 1 to 15 hexes');
    if (i > 0 && Math.abs(len - rows[i - 1]) > 1) {
      throw new Error('Neighbouring map rows may differ by at most one hex');
    }
  });
}

/** Turn a list of row lengths (top to bottom) into axial hex coordinates. */
export function layoutHexes(rows: number[]): { q: number; r: number }[] {
  validateRows(rows);
  const out: { q: number; r: number }[] = [];
  const mid = Math.floor(rows.length / 2);
  let qStart = 0;
  rows.forEach((len, i) => {
    if (i > 0) {
      const prev = rows[i - 1];
      if (len > prev || (len === prev && i % 2 === 0)) qStart -= 1;
    }
    for (let k = 0; k < len; k++) out.push({ q: qStart + k, r: i - mid });
  });
  return out;
}

function buildTopology(rows: number[]): Board {
  const coords = layoutHexes(rows);
  const hexes: Hex[] = [];
  const vertices: Vertex[] = [];
  const edges: Edge[] = [];
  const vertexIds = new Map<string, number>();
  const edgeIds = new Map<string, number>();
  const hexIds = new Map<string, number>();

  coords.forEach(({ q, r }, id) => {
    hexIds.set(`${q},${r}`, id);
    hexes.push({ id, q, r, terrain: 'desert', number: null, vertices: [], edges: [], neighbors: [] });
  });

  for (const hex of hexes) {
    for (const [dx, dy] of CORNERS) {
      const x = 3 * hex.q + dx;
      const y = 3 * hex.r + dy;
      const key = `${x},${y}`;
      let vid = vertexIds.get(key);
      if (vid === undefined) {
        vid = vertices.length;
        vertexIds.set(key, vid);
        vertices.push({ id: vid, x, y, hexes: [], edges: [], adjacent: [], port: null });
      }
      hex.vertices.push(vid);
      vertices[vid].hexes.push(hex.id);
    }
    for (let i = 0; i < 6; i++) {
      const a = hex.vertices[i];
      const b = hex.vertices[(i + 1) % 6];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      let eid = edgeIds.get(key);
      if (eid === undefined) {
        eid = edges.length;
        edgeIds.set(key, eid);
        edges.push({ id: eid, vertices: a < b ? [a, b] : [b, a], hexes: [] });
        vertices[a].edges.push(eid);
        vertices[b].edges.push(eid);
        vertices[a].adjacent.push(b);
        vertices[b].adjacent.push(a);
      }
      hex.edges.push(eid);
      edges[eid].hexes.push(hex.id);
    }
    for (const [dq, dr] of HEX_DIRECTIONS) {
      const n = hexIds.get(`${hex.q + dq},${hex.r + dr}`);
      if (n !== undefined) hex.neighbors.push(n);
    }
  }
  return { rows: [...rows], hexes, vertices, edges, ports: [] };
}

function terrainPool(hexCount: number): Terrain[] {
  const deserts = hexCount < 7 ? 0 : Math.max(1, Math.round(hexCount / 19));
  const land = hexCount - deserts;
  const base = Math.floor(land / 5);
  const extra = land % 5;
  // Wood, sheep and wheat are the commoner terrains, as in the 19-hex layout.
  const order: Terrain[] = ['forest', 'pasture', 'fields', 'hills', 'mountains'];
  const pool: Terrain[] = [];
  order.forEach((terrain, i) => {
    const count = base + (i < extra ? 1 : 0);
    for (let k = 0; k < count; k++) pool.push(terrain);
  });
  for (let k = 0; k < deserts; k++) pool.push('desert');
  return pool;
}

function assignTerrainAndNumbers(board: Board, placement: 'random' | 'balanced', rng: RngHolder): void {
  const terrains = shuffle(rng, terrainPool(board.hexes.length));
  board.hexes.forEach((hex, i) => (hex.terrain = terrains[i]));
  const land = board.hexes.filter((h) => h.terrain !== 'desert');
  const numbers = land.map((_, i) => NUMBER_ORDER[i % NUMBER_ORDER.length]);
  shuffle(rng, numbers);
  land.forEach((hex, i) => (hex.number = numbers[i]));
  if (placement === 'random') return;

  // Balanced: seat the 6s and 8s first on hexes that do not touch each other,
  // then deal the remaining numbers onto what is left.
  const isRed = (n: number) => n === 6 || n === 8;
  const reds = numbers.filter(isRed);
  const others = numbers.filter((n) => !isRed(n));
  for (let attempt = 0; attempt < 200; attempt++) {
    const order = shuffle(rng, [...land]);
    const chosen = new Set<number>();
    for (const hex of order) {
      if (chosen.size === reds.length) break;
      if (!hex.neighbors.some((n) => chosen.has(n))) chosen.add(hex.id);
    }
    if (chosen.size < reds.length) continue;
    shuffle(rng, reds);
    shuffle(rng, others);
    let r = 0;
    let o = 0;
    for (const hex of land) hex.number = chosen.has(hex.id) ? reds[r++] : others[o++];
    return;
  }
  // No separated arrangement found (tiny or odd maps): keep the random deal.
}

/** Coastal edges in order around the outside of the map. */
export function coastline(board: Board): Edge[] {
  const coastal = board.edges.filter((e) => e.hexes.length === 1);
  if (coastal.length === 0) return [];
  const isCoastal = new Set(coastal.map((e) => e.id));
  const ordered: Edge[] = [];
  const start = coastal[0];
  let current = start;
  let vertex = current.vertices[1];
  do {
    ordered.push(current);
    const nextId = board.vertices[vertex].edges.find((e) => isCoastal.has(e) && e !== current.id);
    if (nextId === undefined) break;
    current = board.edges[nextId];
    vertex = current.vertices[0] === vertex ? current.vertices[1] : current.vertices[0];
  } while (current !== start && ordered.length < coastal.length);
  return ordered;
}

function assignPorts(board: Board, rng: RngHolder): void {
  const coast = coastline(board);
  const count = Math.round(coast.length * PORT_DENSITY);
  if (count === 0) return;
  const resources = shuffle(rng, [...RESOURCES]);
  const types: PortType[] = [];
  for (let i = 0; i < count; i++) types.push(i % 2 === 0 ? resources[(i / 2) % resources.length] : 'any');
  shuffle(rng, types);
  const offset = randInt(rng, coast.length);
  for (let i = 0; i < count; i++) {
    const edge = coast[(offset + Math.floor((i * coast.length) / count)) % coast.length];
    board.ports.push({ edge: edge.id, type: types[i] });
    for (const v of edge.vertices) board.vertices[v].port = types[i];
  }
}

export function generateBoard(rows: number[], placement: 'random' | 'balanced', rng: RngHolder): Board {
  const board = buildTopology(rows);
  assignTerrainAndNumbers(board, placement, rng);
  assignPorts(board, rng);
  return board;
}

/** Pixel center of a hex for a given hex size (center to corner). */
export function hexCenter(hex: { q: number; r: number }, size = 1): { x: number; y: number } {
  return { x: size * Math.sqrt(3) * (hex.q + hex.r / 2), y: size * 1.5 * hex.r };
}

/** Pixel position of a vertex for a given hex size. */
export function vertexPosition(v: { x: number; y: number }, size = 1): { x: number; y: number } {
  return { x: size * Math.sqrt(3) * (v.x / 3 + v.y / 6), y: (size * v.y) / 2 };
}
