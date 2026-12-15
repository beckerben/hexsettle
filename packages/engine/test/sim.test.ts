import { describe, expect, it } from 'vitest';
import { MAP_PRESETS, defaultConfig, mapRowsFor, recommendedMap, simulateGame, totalPoints } from '../src/index';

const GAMES_PER_SIZE = 6;

describe('simulated games', () => {
  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10])(
    'plays %i-player games to a finish without breaking a rule',
    (playerCount) => {
      for (let seed = 1; seed <= GAMES_PER_SIZE; seed++) {
        const config = defaultConfig(playerCount, { seed });
        const { state, finished } = simulateGame(config, { verify: true });
        expect(finished, `seed ${seed}`).toBe(true);
        expect(totalPoints(state, state.winner!)).toBeGreaterThanOrEqual(config.victoryPoints);
      }
    },
    120_000,
  );

  it('handles unusual options', () => {
    const variants = [
      defaultConfig(8, { seed: 3, mapRows: [...MAP_PRESETS.medium], friendlyRobber: true, victoryPoints: 8 }),
      defaultConfig(4, { seed: 4, mapRows: [...MAP_PRESETS.huge], numberPlacement: 'random', victoryPoints: 13 }),
      defaultConfig(6, { seed: 5, specialBuildPhase: false, discardLimit: 9 }),
      defaultConfig(3, { seed: 6, mapRows: [2, 3, 4, 3, 2], specialBuildPhase: true }),
    ];
    for (const config of variants) {
      const { finished } = simulateGame(config, { verify: true });
      expect(finished).toBe(true);
    }
  }, 120_000);

  it.each(['strip', 'clustered', 'ring', 'islands', 'triangle', 'square'] as const)(
    'plays games on %s maps to a finish',
    (mapStyle) => {
      for (const [playerCount, seed] of [[2, 1], [4, 2], [6, 3], [10, 4]]) {
        const config = defaultConfig(playerCount, { seed, mapStyle, mapRows: mapRowsFor(recommendedMap(playerCount), mapStyle) });
        const { state, finished } = simulateGame(config, { verify: true });
        expect(finished, `${playerCount} players`).toBe(true);
        expect(totalPoints(state, state.winner!)).toBeGreaterThanOrEqual(config.victoryPoints);
      }
    },
    120_000,
  );

  it('replays identically from the same seeds', () => {
    const a = simulateGame(defaultConfig(5, { seed: 9 }));
    const b = simulateGame(defaultConfig(5, { seed: 9 }));
    expect(a.actions).toBe(b.actions);
    expect(a.state).toEqual(b.state);
  });
});
