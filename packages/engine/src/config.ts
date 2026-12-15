import type { DevCard } from './types';
import { MAP_STYLES, landHexes, validateRows, type MapStyle } from './board';

export interface GameConfig {
  playerCount: number;
  /** Hexes per row, top to bottom. Neighbouring rows differ by at most one. */
  mapRows: number[];
  /** How the map is shaped and dealt. Absent in games saved before there was a choice: classic. */
  mapStyle?: MapStyle;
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

/** Long, narrow layouts with the same number of hexes as each size above. */
const STRIP_ROWS: Record<MapPreset, readonly number[]> = {
  small: [6, 7, 6],
  medium: [7, 8, 8, 7],
  large: [9, 10, 9, 9],
  huge: [10, 11, 12, 11],
  giant: [12, 12, 13, 12, 12],
};

/** Layouts a ring is cut from. The lake takes the middle, so each is larger than its size above. */
const RING_ROWS: Record<MapPreset, readonly number[]> = {
  small: [4, 5, 6, 5, 4], // 22 hexes of land
  medium: [4, 5, 6, 7, 6, 5, 4], // 30
  large: [4, 5, 6, 7, 8, 7, 6, 5, 4], // 38
  huge: [5, 6, 7, 8, 9, 8, 7, 6, 5], // 42
  giant: [6, 7, 8, 9, 10, 11, 10, 9, 8, 7, 6], // 54
};

/** Layouts two islands are cut from. The channel takes one hex from every row but the middle one. */
const ISLAND_ROWS: Record<MapPreset, readonly number[]> = {
  small: [4, 5, 6, 5, 4], // 20 hexes of land
  medium: [6, 7, 8, 7, 6], // 30
  large: [5, 6, 7, 8, 7, 6, 5], // 38
  huge: [6, 7, 8, 9, 8, 7, 6], // 45
  giant: [6, 7, 8, 9, 10, 9, 8, 7, 6], // 62
};

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** One hex at the top, one more in every row below. */
const TRIANGLE_ROWS: Record<MapPreset, readonly number[]> = {
  small: upTo(6), // 21 hexes
  medium: upTo(7), // 28
  large: upTo(8), // 36
  huge: upTo(9), // 45
  giant: upTo(11), // 66
};

/** Rows all the same length, as many as make the map about as tall as it is wide. */
const SQUARE_ROWS: Record<MapPreset, readonly number[]> = {
  small: Array(5).fill(4), // 20 hexes
  medium: Array(6).fill(5), // 30
  large: Array(6).fill(6), // 36
  huge: Array(7).fill(6), // 42
  giant: Array(9).fill(7), // 63
};

const STYLE_ROWS: Record<MapStyle, Record<MapPreset, readonly number[]>> = {
  classic: MAP_PRESETS,
  clustered: MAP_PRESETS,
  strip: STRIP_ROWS,
  ring: RING_ROWS,
  islands: ISLAND_ROWS,
  triangle: TRIANGLE_ROWS,
  square: SQUARE_ROWS,
};

/** The row lengths to build a map of this size and style from. */
export function mapRowsFor(preset: MapPreset, style: MapStyle = 'classic'): number[] {
  return [...STYLE_ROWS[style][preset]];
}

/** How many hexes of land a map of this size and style has. */
export function mapHexCount(preset: MapPreset, style: MapStyle = 'classic'): number {
  return landHexes(mapRowsFor(preset, style), style).length;
}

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
  if (config.mapStyle !== undefined && !MAP_STYLES.includes(config.mapStyle)) throw new Error('Unknown map style');
  const hexCount = landHexes(config.mapRows, config.mapStyle).length;
  // Rough guard so every player can place two starting settlements.
  if (hexCount < config.playerCount * 3) throw new Error('Map is too small for this many players');
}
