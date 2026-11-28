/**
 * Seeded random numbers (mulberry32). The generator state is a single integer
 * stored on whatever object is passed in, so a game's randomness travels with
 * its state and replays are deterministic.
 */
export interface RngHolder {
  rng: number;
}

export function nextRandom(s: RngHolder): number {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = s.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randInt(s: RngHolder, n: number): number {
  return Math.floor(nextRandom(s) * n);
}

export function shuffle<T>(s: RngHolder, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randInt(s, i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
