import { botAction, newBotMemo, type BotLevel, type BotMemo } from './bot';
import type { GameConfig } from './config';
import { nextRandom } from './rng';
import {
  actingPlayers,
  applyAction,
  createGame,
  legalActions,
  type Action,
  type GameState,
} from './rules';
import { RESOURCES, bagTotal, emptyBag } from './types';

export type Policy = (state: GameState, player: number, legal: Action[], random: () => number) => Action;

const BUILD_TYPES = new Set(['placeRoad', 'placeSettlement', 'buildCity', 'buyDevCard']);
const DEV_PLAY_TYPES = new Set(['playKnight', 'playRoadBuilding', 'playYearOfPlenty', 'playMonopoly']);

/**
 * A crude player for exercising the rules: mostly random, but it builds
 * whenever it can so games reach an end. Not meant to play well.
 */
export const eagerRandomPolicy: Policy = (state, player, legal, random) => {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
  const ofType = (type: Action['type']) => legal.filter((a) => a.type === type);

  const responses = ofType('respondTrade');
  if (responses.length > 0) return pick(responses);
  const confirms = ofType('confirmTrade');
  if (confirms.length > 0) return pick(confirms);
  const cancels = ofType('cancelTrade');
  if (cancels.length > 0) return cancels[0];

  const myMainTurn = state.phase === 'main' && state.currentPlayer === player && state.freeRoads === 0;
  if (myMainTurn && random() < 0.05) {
    const hand = state.players[player].resources;
    const have = RESOURCES.filter((r) => hand[r] > 0);
    if (have.length > 0) {
      const give = pick(have);
      const want = pick(RESOURCES.filter((r) => r !== give));
      return { type: 'offerTrade', player, give: { [give]: 1 }, want: { [want]: 1 } };
    }
  }

  const strong = legal.filter((a) => a.type === 'buildCity' || a.type === 'placeSettlement');
  if (strong.length > 0 && state.phase !== 'setup') return pick(strong);
  const devPlays = legal.filter((a) => DEV_PLAY_TYPES.has(a.type));
  if (devPlays.length > 0 && random() < 0.4) return pick(devPlays);
  const builds = legal.filter((a) => BUILD_TYPES.has(a.type));
  if (builds.length > 0 && (state.phase === 'setup' || state.freeRoads > 0 || random() < 0.6)) return pick(builds);
  const bankTrades = ofType('bankTrade');
  if (bankTrades.length > 0 && random() < 0.2) return pick(bankTrades);

  const rest = legal.filter((a) => !BUILD_TYPES.has(a.type) && !DEV_PLAY_TYPES.has(a.type) && a.type !== 'bankTrade');
  const choice = pick(rest.length > 0 ? rest : legal);
  return choice.type === 'discard' && random() < 0.5 ? randomDiscard(state, player, random) : choice;
};

/** The rule-based bot as a policy. Each call makes a fresh set of memories, so use one per game. */
export function botPolicy(level: BotLevel = 'normal'): Policy {
  const memos = new Map<number, BotMemo>();
  return (state, player, legal) => {
    let memo = memos.get(player);
    if (!memo) memos.set(player, (memo = newBotMemo(level, state.config.seed * 31 + player + 1)));
    // With every seat simulated nobody is slow to answer, so the bot never has to wait.
    return botAction(state, player, memo) ?? legal[legal.length - 1];
  };
}

/** Throws if the state breaks a rule that must always hold. */
export function checkInvariants(state: GameState): void {
  const { config, board } = state;
  const problem = (message: string): never => {
    throw new Error(`Invariant broken: ${message}`);
  };

  for (const r of RESOURCES) {
    let total = state.bank[r];
    if (state.bank[r] < 0) problem(`bank has negative ${r}`);
    for (const p of state.players) {
      if (p.resources[r] < 0) problem(`player ${p.id} has negative ${r}`);
      total += p.resources[r];
    }
    if (total !== config.bankPerResource) problem(`${r} cards total ${total}, expected ${config.bankPerResource}`);
  }

  const deckSize = Object.values(config.devDeck).reduce((a, b) => a + b, 0);
  const held = state.players.reduce((n, p) => n + p.devCards.length + p.newDevCards.length, 0);
  if (state.devDeck.length + held > deckSize) problem('more development cards than the deck holds');

  const counts = state.players.map(() => ({ roads: 0, settlements: 0, cities: 0 }));
  state.roads.forEach((owner) => {
    if (owner !== null) counts[owner].roads += 1;
  });
  state.buildings.forEach((b, vertex) => {
    if (!b) return;
    counts[b.owner][b.type === 'city' ? 'cities' : 'settlements'] += 1;
    if (board.vertices[vertex].adjacent.some((a) => state.buildings[a])) problem(`buildings too close at vertex ${vertex}`);
  });
  for (const p of state.players) {
    const c = counts[p.id];
    if (c.roads + p.roadsLeft !== config.pieces.roads) problem(`player ${p.id} road count`);
    if (c.settlements + p.settlementsLeft !== config.pieces.settlements) problem(`player ${p.id} settlement count`);
    if (c.cities + p.citiesLeft !== config.pieces.cities) problem(`player ${p.id} city count`);
    if (p.roadsLeft < 0 || p.settlementsLeft < 0 || p.citiesLeft < 0) problem(`player ${p.id} has negative pieces`);
  }

  if (state.phase === 'discard' && Object.keys(state.pendingDiscards).length === 0) problem('discard phase with nobody discarding');
  if (state.phase !== 'gameOver' && actingPlayers(state).length === 0) problem('nobody can act');
  if (!board.hexes[state.robberHex]) problem('robber is off the map');
}

export interface SimResult {
  state: GameState;
  actions: number;
  finished: boolean;
}

export interface SimOptions {
  policy?: Policy;
  /** One policy per seat; overrides `policy`. */
  policies?: Policy[];
  /** Seed for the players' choices, separate from the game's own seed. */
  policySeed?: number;
  maxActions?: number;
  /** Check invariants after every action. Slower, for tests. */
  verify?: boolean;
}

/** Play a whole game with every seat run by the same policy. */
export function simulateGame(config: GameConfig, options: SimOptions = {}): SimResult {
  const policy = options.policy ?? eagerRandomPolicy;
  const maxActions = options.maxActions ?? 50_000;
  const holder = { rng: options.policySeed ?? config.seed ^ 0x5eed };
  const random = () => nextRandom(holder);

  let state = createGame(config);
  let actions = 0;
  if (options.verify) checkInvariants(state);
  while (state.phase !== 'gameOver' && actions < maxActions) {
    const player = actingPlayers(state)[0];
    const legal = legalActions(state, player);
    if (legal.length === 0) throw new Error(`Player ${player} has no legal action in phase ${state.phase}`);
    const action = (options.policies?.[player] ?? policy)(state, player, legal, random);
    state = applyAction(state, action);
    actions += 1;
    if (options.verify) checkInvariants(state);
  }
  return { state, actions, finished: state.phase === 'gameOver' };
}

function randomDiscard(state: GameState, player: number, random: () => number): Action {
  const hand = { ...state.players[player].resources };
  const resources = emptyBag();
  for (let i = 0; i < state.pendingDiscards[player]; i++) {
    let n = Math.floor(random() * bagTotal(hand));
    for (const r of RESOURCES) {
      if (n < hand[r]) {
        hand[r] -= 1;
        resources[r] += 1;
        break;
      }
      n -= hand[r];
    }
  }
  return { type: 'discard', player, resources };
}
