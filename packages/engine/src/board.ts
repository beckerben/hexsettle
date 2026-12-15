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

/**
 * How the map is shaped and dealt. "strip" is long and narrow, "clustered" deals each terrain in
 * patches, "ring" is a band of land around a lake, and "islands" is two islands with a channel
 * between them and one hex of land joining them. "triangle" and "square" are shapes made by their rows alone.
 */
export const MAP_STYLES = ['classic', 'strip', 'clustered', 'ring', 'islands', 'triangle', 'square'] as const;
export type MapStyle = (typeof MAP_STYLES)[number];

/** A ring is this many hexes thick; everything further from the outer coast is lake. */
const RING_THICKNESS = 2;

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

/**
 * The hexes of a map that are land. Most styles use the whole layout. A ring drops the hexes deep
 * inside it, leaving a lake, and islands drop one hex from the middle of every row but the middle
 * one, leaving a channel with a single hex of land across it. A layout too small for either is left whole.
 */
export function landHexes(rows: number[], style: MapStyle = 'classic'): { q: number; r: number }[] {
  const coords = layoutHexes(rows);
  const key = (q: number, r: number) => `${q},${r}`;
  if (style === 'islands') {
    if (Math.min(...rows) < 3) return coords;
    // How far right a hex sits, in hex widths. Rows are centered on the middle row.
    const across = (c: { q: number; r: number }) => c.q + c.r / 2;
    const middle = coords.filter((c) => c.r === 0).map(across);
    const center = (middle[0] + middle[middle.length - 1]) / 2;
    const water = new Set<string>();
    let ties = 0;
    for (let r = coords[0].r; r <= coords[coords.length - 1].r; r++) {
      const row = coords.filter((c) => c.r === r);
      const nearest = Math.min(...row.map((c) => Math.abs(across(c) - center)));
      const closest = row.filter((c) => Math.abs(across(c) - center) < nearest + 0.01);
      // A row with no hex dead center gives up the one to the left, then the right, by turns, so
      // the channel winds down the middle and the islands come out the same size.
      // The middle row keeps its hex: the one way across.
      if (r === 0) continue;
      const gone = closest.length > 1 ? closest[ties++ % 2] : closest[0];
      water.add(key(gone.q, gone.r));
    }
    return coords.filter((c) => !water.has(key(c.q, c.r)));
  }
  if (style !== 'ring') return coords;
  const left = new Set(coords.map((c) => key(c.q, c.r)));
  const kept: { q: number; r: number }[] = [];
  for (let layer = 0; layer < RING_THICKNESS; layer++) {
    const edge = coords.filter((c) => left.has(key(c.q, c.r)) && HEX_DIRECTIONS.some(([dq, dr]) => !left.has(key(c.q + dq, c.r + dr))));
    for (const c of edge) left.delete(key(c.q, c.r));
    kept.push(...edge);
  }
  if (left.size === 0) return coords;
  // Back in layout order, so hex ids still run left to right, top to bottom.
  const land = new Set(kept.map((c) => key(c.q, c.r)));
  return coords.filter((c) => land.has(key(c.q, c.r)));
}

function buildTopology(rows: number[], coords: { q: number; r: number }[]): Board {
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

/** The most hexes of one terrain that are dealt as a single patch on a clustered map. */
const PATCH_SIZE = 5;

/**
 * Deal the terrains in patches: each patch starts on a free hex and grows into free neighbours,
 * so forests sit by forests and hills by hills. Deserts are dealt singly.
 */
function clusteredTerrains(board: Board, rng: RngHolder): Terrain[] {
  const counts = new Map<Terrain, number>();
  for (const terrain of terrainPool(board.hexes.length)) counts.set(terrain, (counts.get(terrain) ?? 0) + 1);
  const patches: { terrain: Terrain; size: number }[] = [];
  for (const [terrain, count] of counts) {
    const parts = terrain === 'desert' ? count : Math.ceil(count / PATCH_SIZE);
    for (let i = 0; i < parts; i++) patches.push({ terrain, size: Math.floor(count / parts) + (i < count % parts ? 1 : 0) });
  }
  // Big patches first, while there is still room for them to stay in one piece.
  shuffle(rng, patches).sort((a, b) => b.size - a.size);
  const out: (Terrain | null)[] = board.hexes.map(() => null);
  const free = () => board.hexes.filter((h) => out[h.id] === null);
  const pick = <T,>(list: T[]): T => list[randInt(rng, list.length)];
  for (const { terrain, size } of patches) {
    // Start away from the same terrain when possible, so two patches do not merge into one.
    const open = free();
    const apart = open.filter((h) => !h.neighbors.some((n) => out[n] === terrain));
    const patch = [pick(apart.length > 0 ? apart : open)];
    out[patch[0].id] = terrain;
    while (patch.length < size) {
      const around = [...new Set(patch.flatMap((h) => h.neighbors))].filter((n) => out[n] === null);
      const next = around.length > 0 ? board.hexes[pick(around)] : pick(free());
      out[next.id] = terrain;
      patch.push(next);
    }
  }
  return out as Terrain[];
}

function assignTerrainAndNumbers(board: Board, placement: 'random' | 'balanced', rng: RngHolder, style: MapStyle): void {
  const terrains = style === 'clustered' ? clusteredTerrains(board, rng) : shuffle(rng, terrainPool(board.hexes.length));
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

/**
 * Coastal edges in order around the outside of the map. A map with a lake has a second, shorter
 * shore around it, which is not part of this.
 */
export function coastline(board: Board): Edge[] {
  return shores(board)[0] ?? [];
}

/** Every shore of the map as its own loop of edges in order, longest first. */
function shores(board: Board): Edge[][] {
  const coastal = board.edges.filter((e) => e.hexes.length === 1);
  const isCoastal = new Set(coastal.map((e) => e.id));
  const seen = new Set<number>();
  const loops: Edge[][] = [];
  for (const start of coastal) {
    if (seen.has(start.id)) continue;
    const ordered: Edge[] = [];
    let current = start;
    let vertex = current.vertices[1];
    do {
      ordered.push(current);
      seen.add(current.id);
      const nextId = board.vertices[vertex].edges.find((e) => isCoastal.has(e) && e !== current.id);
      if (nextId === undefined) break;
      current = board.edges[nextId];
      vertex = current.vertices[0] === vertex ? current.vertices[1] : current.vertices[0];
    } while (current !== start && ordered.length < coastal.length);
    loops.push(ordered);
  }
  // Sorting is stable, so loops of the same length stay in map order.
  return loops.sort((a, b) => b.length - a.length);
}

/**
 * Whether a coastal edge looks out on the open sea, and not on a lake or channel: water where the
 * layout had a hex that the map type took away.
 */
function facesOpenSea(board: Board, edge: Edge, inland: Set<string>): boolean {
  const hex = board.hexes[edge.hexes[0]];
  const center = hexCenter(hex);
  const [a, b] = edge.vertices.map((v) => vertexPosition(board.vertices[v]));
  // The hex that would be on the far side of the edge, back in hex coordinates.
  const x = a.x + b.x - center.x;
  const y = a.y + b.y - center.y;
  const r = Math.round(y / 1.5);
  const q = Math.round(x / Math.sqrt(3) - r / 2);
  return !inland.has(`${q},${r}`);
}

function assignPorts(board: Board, rng: RngHolder): void {
  const land = new Set(board.hexes.map((h) => `${h.q},${h.r}`));
  const inland = new Set(
    layoutHexes(board.rows)
      .map((c) => `${c.q},${c.r}`)
      .filter((k) => !land.has(k)),
  );
  const resources = shuffle(rng, [...RESOURCES]);
  let dealt = 0;
  for (const loop of shores(board)) {
    const coast = loop.filter((edge) => facesOpenSea(board, edge, inland));
    const count = Math.round(coast.length * PORT_DENSITY);
    if (count === 0) continue;
    const types: PortType[] = [];
    for (let i = 0; i < count; i++, dealt++) types.push(dealt % 2 === 0 ? resources[(dealt / 2) % resources.length] : 'any');
    shuffle(rng, types);
    const offset = randInt(rng, coast.length);
    for (let i = 0; i < count; i++) {
      const edge = coast[(offset + Math.floor((i * coast.length) / count)) % coast.length];
      board.ports.push({ edge: edge.id, type: types[i] });
      for (const v of edge.vertices) board.vertices[v].port = types[i];
    }
  }
}

export function generateBoard(rows: number[], placement: 'random' | 'balanced', rng: RngHolder, style: MapStyle = 'classic'): Board {
  const board = buildTopology(rows, landHexes(rows, style));
  assignTerrainAndNumbers(board, placement, rng, style);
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
