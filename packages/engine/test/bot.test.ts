import { describe, expect, it } from 'vitest';
import {
  applyAction,
  botAction,
  botPolicy,
  defaultConfig,
  eagerRandomPolicy,
  newBotMemo,
  createGame,
  simulateGame,
  type GameState,
} from '../src/index';

describe('bots', () => {
  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10])('finish %i-player games among themselves in a sensible number of turns', (playerCount) => {
    for (let seed = 1; seed <= 5; seed++) {
      const { state, finished } = simulateGame(defaultConfig(playerCount, { seed }), { verify: true, policy: botPolicy() });
      expect(finished, `seed ${seed}`).toBe(true);
      expect(state.turnNumber, `seed ${seed}`).toBeLessThan(250);
    }
  });

  it('beat random players nearly every time', () => {
    let wins = 0;
    const games = 20;
    for (let seed = 1; seed <= games; seed++) {
      const seat = seed % 4;
      const bot = botPolicy();
      const policies = [0, 1, 2, 3].map((s) => (s === seat ? bot : eagerRandomPolicy));
      const { state } = simulateGame(defaultConfig(4, { seed }), { policies });
      if (state.winner === seat) wins += 1;
    }
    expect(wins).toBeGreaterThanOrEqual(17);
  });

  it('answer an offer of cards for anything by naming a price, and sell spare cards the same way', () => {
    // Play bots through setup, then put a person's open offers in front of the bot in seat 1.
    let state: GameState = createGame(defaultConfig(3, { seed: 7, debugDice: true }));
    const memos = [0, 1, 2].map((seat) => newBotMemo('normal', seat + 1));
    while (state.phase === 'setup') state = applyAction(state, botAction(state, state.currentPlayer, memos[state.currentPlayer])!);
    state = applyAction(state, { type: 'rollDice', player: state.currentPlayer, dice: [1, 1] });
    const from = state.currentPlayer;
    const bot = (from + 1) % 3;
    // One wheat short of a city, with a sheep to spare.
    state.players[from].resources = { wood: 0, brick: 0, sheep: 0, wheat: 2, ore: 0 };
    state.players[bot].resources = { wood: 0, brick: 0, sheep: 1, wheat: 1, ore: 3 };

    const offered = applyAction(state, { type: 'offerTrade', player: from, give: { wheat: 1 }, want: {} });
    const answer = botAction(offered, bot, memos[bot])!;
    expect(answer).toMatchObject({ type: 'counterTrade', want: { wheat: 1 } });
    const done = applyAction(applyAction(offered, answer), { type: 'confirmTrade', player: from, with: bot });
    expect(done.players[bot].resources).toMatchObject({ wheat: 2, sheep: 0 });

    const asked = applyAction(state, { type: 'offerTrade', player: from, give: {}, want: { sheep: 1 } });
    expect(botAction(asked, bot, memos[bot])).toMatchObject({ type: 'counterTrade', give: { sheep: 1 }, want: { wheat: 1 } });
    // A card it needs itself is not for sale.
    const needed = applyAction(state, { type: 'offerTrade', player: from, give: {}, want: { ore: 1 } });
    expect(botAction(needed, bot, memos[bot])).toMatchObject({ type: 'respondTrade', accept: false });
  });

  it('cope with unusual options', () => {
    const configs = [
      defaultConfig(8, { seed: 2, friendlyRobber: true, victoryPoints: 12 }),
      defaultConfig(3, { seed: 3, mapRows: [5, 6, 7, 8, 7, 6, 5], specialBuildPhase: true, numberPlacement: 'random' }),
      defaultConfig(6, { seed: 4, mapRows: [3, 4, 5, 4, 3], specialBuildPhase: false }),
    ];
    for (const config of configs) {
      expect(simulateGame(config, { verify: true, policy: botPolicy(), maxActions: 20_000 }).finished).toBe(true);
    }
  });
});

describe('bot levels', () => {
  const winsFor = (level: 'easy' | 'hard', games: number) => {
    let wins = 0;
    for (let seed = 1; seed <= games; seed++) {
      const seat = seed % 4;
      const star = botPolicy(level);
      const rest = botPolicy('normal');
      const policies = [0, 1, 2, 3].map((s) => (s === seat ? star : rest));
      if (simulateGame(defaultConfig(4, { seed }), { policies }).state.winner === seat) wins += 1;
    }
    return wins;
  };

  // Even odds against three normal bots would be 25 wins in 100.
  it('easy loses to normal bots far more often than not', () => {
    expect(winsFor('easy', 100)).toBeLessThan(15);
  });

  it('hard beats normal bots more often than even odds', () => {
    expect(winsFor('hard', 100)).toBeGreaterThan(28);
  });
});
