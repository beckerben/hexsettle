import type { DevCard } from './types';
import { validateRows } from './board';

export interface GameConfig {
  playerCount: number;
  /** Hexes per row, top to bottom. Neighbouring rows differ by at most one. */
  mapRows: number[];
  victoryPoints: number;
  /** "balanced" keeps 6s and 8s from sitting next to each other. */
  numberPlacement: 'random' | 'balanced';
  /**
   * "balanced" deals rolls from a shuffled deck of all 36 two-dice combinations, so every 36
   * rolls contain each exactly once (six 7s, one 2, one 12, and so on).
   */
  dice: 'random' | 'balanced';
  /** Holding more than this many cards on a 7 means discarding half. */
  discardLimit: number;
  /** The robber cannot be placed on players with fewer than 3 visible points. */
  friendlyRobber: boolean;
  /** After each turn, every other player gets a build-only phase. */
  specialBuildPhase: boolean;
  bankPerResource: number;
  devDeck: Record<DevCard, number>;
  pieces: { roads: number; settlements: number; cities: number };
  seed: number;
  /** Lets a rollDice action carry its own dice. For tests only. */
  debugDice: boolean;
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 10;

export const MAP_PRESETS = {
  small: [3, 4, 5, 4, 3], // 19 hexes
  medium: [3, 4, 5, 6, 5, 4, 3], // 30 hexes
  large: [4, 5, 6, 7, 6, 5, 4], // 37 hexes
  huge: [5, 6, 7, 8, 7, 6, 5], // 44 hexes
  giant: [5, 6, 7, 8, 9, 8, 7, 6, 5], // 61 hexes
} as const;
export type MapPreset = keyof typeof MAP_PRESETS;

export function recommendedMap(playerCount: number): MapPreset {
  if (playerCount <= 4) return 'small';
  if (playerCount <= 6) return 'medium';
  if (playerCount === 7) return 'large';
  if (playerCount === 8) return 'huge';
  return 'giant';
}

const DEV_DECKS: Record<DevCard, number>[] = [
  { knight: 14, victoryPoint: 5, roadBuilding: 2, yearOfPlenty: 2, monopoly: 2 },
  { knight: 20, victoryPoint: 5, roadBuilding: 3, yearOfPlenty: 3, monopoly: 3 },
  { knight: 26, victoryPoint: 6, roadBuilding: 4, yearOfPlenty: 4, monopoly: 4 },
  { knight: 32, victoryPoint: 7, roadBuilding: 5, yearOfPlenty: 5, monopoly: 5 },
];

export function defaultConfig(playerCount: number, overrides: Partial<GameConfig> = {}): GameConfig {
  const tier = playerCount <= 4 ? 0 : playerCount <= 6 ? 1 : playerCount <= 8 ? 2 : 3;
  const config: GameConfig = {
    playerCount,
    mapRows: [...MAP_PRESETS[recommendedMap(playerCount)]],
    victoryPoints: 10,
    numberPlacement: 'balanced',
    dice: 'random',
    discardLimit: 7,
    friendlyRobber: false,
    specialBuildPhase: playerCount >= 5,
    bankPerResource: 19 + 5 * tier,
    devDeck: { ...DEV_DECKS[tier] },
    pieces: { roads: 15, settlements: 5, cities: 4 },
    seed: 1,
    debugDice: false,
    ...overrides,
  };
  validateConfig(config);
  return config;
}

export function validateConfig(config: GameConfig): void {
  const int = (n: unknown, min: number, max: number, what: string) => {
    if (!Number.isInteger(n) || (n as number) < min || (n as number) > max) {
      throw new Error(`${what} must be a whole number from ${min} to ${max}`);
    }
  };
  int(config.playerCount, MIN_PLAYERS, MAX_PLAYERS, 'Player count');
  validateRows(config.mapRows);
  int(config.victoryPoints, 3, 30, 'Victory points');
  int(config.discardLimit, 1, 99, 'Discard limit');
  int(config.bankPerResource, 5, 99, 'Bank size');
  int(config.pieces.roads, 2, 50, 'Roads');
  int(config.pieces.settlements, 2, 20, 'Settlements');
  int(config.pieces.cities, 0, 20, 'Cities');
  for (const n of Object.values(config.devDeck)) int(n, 0, 99, 'Development card count');
  const hexCount = config.mapRows.reduce((a, b) => a + b, 0);
  // Rough guard so every player can place two starting settlements.
  if (hexCount < config.playerCount * 3) throw new Error('Map is too small for this many players');
}
