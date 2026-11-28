import { describe, expect, it } from 'vitest';
import { MAP_PRESETS, coastline, generateBoard, layoutHexes, validateRows } from '../src/index';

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
