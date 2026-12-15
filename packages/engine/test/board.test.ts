import { describe, expect, it } from 'vitest';
import {
  MAP_PRESETS,
  MAP_STYLES,
  coastline,
  generateBoard,
  layoutHexes,
  mapHexCount,
  mapRowsFor,
  validateRows,
  type MapPreset,
} from '../src/index';

const make = (rows: readonly number[], seed = 7, placement: 'random' | 'balanced' = 'balanced') =>
  generateBoard([...rows], placement, { rng: seed });

describe('board generation', () => {
  it('builds the classic 19-hex map', () => {
    const board = make(MAP_PRESETS.small);
    expect(board.hexes).toHaveLength(19);
    expect(board.vertices).toHaveLength(54);
    expect(board.edges).toHaveLength(72);
    expect(coastline(board)).toHaveLength(30);
    expect(board.ports).toHaveLength(9);
    expect(board.ports.filter((p) => p.type === 'any')).toHaveLength(4);
    expect(board.hexes.filter((h) => h.terrain === 'desert')).toHaveLength(1);
    const count = (t: string) => board.hexes.filter((h) => h.terrain === t).length;
    expect([count('forest'), count('pasture'), count('fields'), count('hills'), count('mountains')]).toEqual([4, 4, 4, 3, 3]);
    const numbers = board.hexes.flatMap((h) => (h.number === null ? [] : [h.number])).sort((a, b) => a - b);
    expect(numbers).toEqual([2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12]);
  });

  it.each([
    ['medium', 30, 11],
    ['large', 37, 13],
    ['huge', 44, 14],
    ['giant', 61, 16],
  ] as const)('builds the %s map', (preset, hexCount, portCount) => {
    const board = make(MAP_PRESETS[preset]);
    expect(board.hexes).toHaveLength(hexCount);
    expect(board.ports).toHaveLength(portCount);
    expect(board.hexes.filter((h) => h.terrain === 'desert')).toHaveLength(hexCount > 50 ? 3 : 2);
    for (const hex of board.hexes) {
      expect(hex.vertices).toHaveLength(6);
      expect(hex.number === null).toBe(hex.terrain === 'desert');
    }
    for (const v of board.vertices) {
      expect(v.adjacent.length).toBeGreaterThanOrEqual(2);
      expect(v.adjacent.length).toBeLessThanOrEqual(3);
    }
    // No two ports share a corner.
    const corners = board.ports.flatMap((p) => board.edges[p.edge].vertices);
    expect(new Set(corners).size).toBe(corners.length);
  });

  it('keeps 6s and 8s apart when balanced', () => {
    for (let seed = 1; seed <= 40; seed++) {
      for (const rows of Object.values(MAP_PRESETS)) {
        const board = make(rows, seed);
        for (const hex of board.hexes) {
          if (hex.number !== 6 && hex.number !== 8) continue;
          for (const n of hex.neighbors) expect([6, 8]).not.toContain(board.hexes[n].number);
        }
      }
    }
  });

  it('is repeatable for a seed and varies between seeds', () => {
    const a = make(MAP_PRESETS.huge, 42);
    const b = make(MAP_PRESETS.huge, 42);
    const c = make(MAP_PRESETS.huge, 43);
    expect(a).toEqual(b);
    expect(a.hexes.map((h) => h.terrain)).not.toEqual(c.hexes.map((h) => h.terrain));
  });

  it('lays out a regular hexagon symmetrically', () => {
    const coords = layoutHexes([3, 4, 5, 4, 3]);
    const keys = new Set(coords.map((c) => `${c.q},${c.r}`));
    for (const c of coords) expect(keys.has(`${-c.q},${-c.r}`)).toBe(true);
  });

  it('rejects ragged maps', () => {
    expect(() => validateRows([3, 5, 3])).toThrow();
    expect(() => validateRows([])).toThrow();
  });
});

describe('map types', () => {
  const presets = Object.keys(MAP_PRESETS) as MapPreset[];

  it('builds every size of every type as one connected piece of land', () => {
    for (const style of MAP_STYLES) {
      for (const preset of presets) {
        const board = generateBoard(mapRowsFor(preset, style), 'balanced', { rng: 11 }, style);
        expect(board.hexes).toHaveLength(mapHexCount(preset, style));
        const seen = new Set([0]);
        const queue = [0];
        while (queue.length > 0) for (const n of board.hexes[queue.pop()!].neighbors) if (!seen.has(n)) queue.push(n), seen.add(n);
        expect(seen.size).toBe(board.hexes.length);
        expect(board.ports.length).toBeGreaterThan(0);
        expect(board.hexes.filter((h) => h.terrain === 'desert').length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps the long and narrow maps the same size as the classic ones, but wider than tall', () => {
    for (const preset of presets) {
      expect(mapHexCount(preset, 'strip')).toBe(mapHexCount(preset, 'classic'));
      const rows = mapRowsFor(preset, 'strip');
      expect(Math.max(...rows)).toBeGreaterThanOrEqual(2 * rows.length);
    }
  });

  it('leaves a lake in the middle of a ring, with every port on the outer coast', () => {
    for (const preset of presets) {
      const rows = mapRowsFor(preset, 'ring');
      const board = generateBoard(rows, 'balanced', { rng: 5 }, 'ring');
      expect(board.hexes.length).toBeLessThan(layoutHexes(rows).length);
      // No hex is more than one step from water: the band is two hexes thick.
      const coastal = new Set(board.hexes.filter((h) => h.neighbors.length < 6).map((h) => h.id));
      for (const hex of board.hexes) expect(coastal.has(hex.id) || hex.neighbors.some((n) => coastal.has(n))).toBe(true);
      const outer = new Set(coastline(board).map((e) => e.id));
      const shores = board.edges.filter((e) => e.hexes.length === 1);
      expect(outer.size).toBeLessThan(shores.length);
      expect(outer.size).toBeGreaterThan(shores.length / 2);
      for (const port of board.ports) expect(outer.has(port.edge)).toBe(true);
    }
  });

  it('cuts two islands of about the same size, joined by one hex, with ports on both and none in the channel', () => {
    for (const preset of presets) {
      const rows = mapRowsFor(preset, 'islands');
      const board = generateBoard(rows, 'balanced', { rng: 3 }, 'islands');
      expect(board.hexes).toHaveLength(layoutHexes(rows).length - rows.length + 1);
      const water = layoutHexes(rows).filter((c) => !board.hexes.some((h) => h.q === c.q && h.r === c.r));
      expect(water.some((c) => c.r === 0)).toBe(false);
      // Only the middle row holds the two islands together: take a hex out there and they part.
      const reach = (from: number, without: number) => {
        const seen = new Set([from]);
        const queue = [from];
        while (queue.length > 0)
          for (const n of board.hexes[queue.pop()!].neighbors) if (n !== without && !seen.has(n)) queue.push(n), seen.add(n);
        return seen;
      };
      const splits = board.hexes.filter((h) => reach(h.id === 0 ? 1 : 0, h.id).size < board.hexes.length - 1);
      // In a middle row with no hex dead center, the hex beside the bridge is as narrow a way through.
      expect(splits.length).toBeGreaterThanOrEqual(1);
      expect(splits.length).toBeLessThanOrEqual(2);
      for (const hex of splits) expect(hex.r).toBe(0);
      const uneven = (hex: (typeof splits)[number]) => Math.abs(2 * reach(hex.id === 0 ? 1 : 0, hex.id).size - (board.hexes.length - 1));
      const bridge = [...splits].sort((a, b) => uneven(a) - uneven(b))[0];
      const west = reach(0, bridge.id);
      const east = reach(board.hexes.find((h) => h.id !== bridge.id && !west.has(h.id))!.id, bridge.id);
      expect(west.size + east.size).toBe(board.hexes.length - 1);
      expect(Math.abs(west.size - east.size)).toBeLessThanOrEqual(1);
      // The islands share no corner of their own, so every road between them runs along the bridge.
      const corners = (hexes: Set<number>) => new Set([...hexes].flatMap((h) => board.hexes[h].vertices));
      const eastCorners = corners(east);
      expect([...corners(west)].some((v) => eastCorners.has(v))).toBe(false);
      const portHexes = board.ports.map((p) => board.edges[p.edge].hexes[0]);
      expect(portHexes.some((h) => west.has(h))).toBe(true);
      expect(portHexes.some((h) => east.has(h))).toBe(true);
      for (const port of board.ports) {
        const edge = board.edges[port.edge];
        const [a, b] = edge.vertices.map((v) => board.vertices[v]);
        const hex = board.hexes[edge.hexes[0]];
        // The hex across the edge, in the corner grid, where a hex center is at (3q, 3r).
        const far = { x: a.x + b.x - 3 * hex.q, y: a.y + b.y - 3 * hex.r };
        for (const gap of water) expect(Math.abs(far.x - 3 * gap.q) + Math.abs(far.y - 3 * gap.r)).toBeGreaterThan(0.5);
      }
    }
  });

  it('builds a triangle and a square', () => {
    expect(mapRowsFor('small', 'triangle')).toEqual([1, 2, 3, 4, 5, 6]);
    for (const preset of presets) {
      const rows = mapRowsFor(preset, 'square');
      expect(new Set(rows).size).toBe(1);
      // About as wide as tall: a row of hexes is 1.73 across and rows are 1.5 apart.
      const wide = (rows[0] + 0.5) * Math.sqrt(3);
      const tall = rows.length * 1.5 + 0.5;
      expect(wide / tall).toBeGreaterThan(0.8);
      expect(wide / tall).toBeLessThan(1.25);
    }
  });

  it('puts like terrain together on a clustered map', () => {
    // Share of neighbouring pairs of hexes with the same terrain, over many maps.
    const alike = (style: 'classic' | 'clustered') => {
      let same = 0;
      let pairs = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const board = generateBoard([...MAP_PRESETS.large], 'balanced', { rng: seed }, style);
        for (const hex of board.hexes) for (const n of hex.neighbors) if (n > hex.id) (pairs += 1), (same += board.hexes[n].terrain === hex.terrain ? 1 : 0);
        const count = (list: typeof board.hexes) => list.map((h) => h.terrain).sort().join();
        expect(count(board.hexes)).toBe(count(generateBoard([...MAP_PRESETS.large], 'balanced', { rng: seed }).hexes));
      }
      return same / pairs;
    };
    expect(alike('clustered')).toBeGreaterThan(2 * alike('classic'));
  });

  it('still deals a classic map exactly as before', () => {
    const plain = generateBoard([...MAP_PRESETS.medium], 'balanced', { rng: 9 });
    expect(generateBoard([...MAP_PRESETS.medium], 'balanced', { rng: 9 }, 'classic')).toEqual(plain);
  });
});
