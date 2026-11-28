import { describe, expect, it } from 'vitest';
import {
  RESOURCES,
  RuleError,
  applyAction,
  bankRatio,
  createGame,
  defaultConfig,
  legalActions,
  isOpenOffer,
  longestRoadLength,
  publicPoints,
  upgradeSavedState,
  viewFor,
  type Action,
  type GameConfig,
  type GameState,
} from '../src/index';

function newGame(playerCount = 4, overrides: Partial<GameConfig> = {}): GameState {
  return createGame(defaultConfig(playerCount, { seed: 11, debugDice: true, ...overrides }));
}

/** Take the first legal option each time until setup is over. */
function finishSetup(state: GameState): GameState {
  while (state.phase === 'setup') {
    state = applyAction(state, legalActions(state, state.currentPlayer)[0]);
  }
  return state;
}

/** Vertices of a simple path of `length` edges that avoids existing buildings. */
function findPath(state: GameState, length: number): number[] {
  const { vertices } = state.board;
  const free = (v: number) => !state.buildings[v] && !vertices[v].adjacent.some((a) => state.buildings[a]);
  const extend = (path: number[]): number[] | null => {
    if (path.length === length + 1) return path;
    for (const next of vertices[path[path.length - 1]].adjacent) {
      if (path.includes(next) || !free(next)) continue;
      const found = extend([...path, next]);
      if (found) return found;
    }
    return null;
  };
  for (const v of vertices) {
    if (!free(v.id)) continue;
    const found = extend([v.id]);
    if (found) return found;
  }
  throw new Error('no path found');
}

function edgeBetween(state: GameState, a: number, b: number): number {
  return state.board.edges.find((e) => e.vertices.includes(a) && e.vertices.includes(b))!.id;
}

describe('setup', () => {
  it('runs round the table and back, then hands the first turn to seat 0', () => {
    let state = newGame(4);
    const order: number[] = [];
    while (state.phase === 'setup') {
      if (state.setup!.step === 'settlement') order.push(state.currentPlayer);
      state = applyAction(state, legalActions(state, state.currentPlayer)[0]);
    }
    expect(order).toEqual([0, 1, 2, 3, 3, 2, 1, 0]);
    expect(state.phase).toBe('roll');
    expect(state.currentPlayer).toBe(0);
    for (const p of state.players) {
      expect(p.settlementsLeft).toBe(3);
      expect(p.roadsLeft).toBe(13);
      expect(publicPoints(state, p.id)).toBe(2);
    }
  });

  it('enforces the distance rule and turn order', () => {
    let state = newGame(3);
    const vertex = state.board.vertices[0];
    expect(() => applyAction(state, { type: 'placeSettlement', player: 1, vertex: 0 })).toThrow(RuleError);
    state = applyAction(state, { type: 'placeSettlement', player: 0, vertex: 0 });
    expect(() => applyAction(state, { type: 'placeRoad', player: 0, edge: 999 })).toThrow(RuleError);
    state = applyAction(state, { type: 'placeRoad', player: 0, edge: vertex.edges[0] });
    expect(() => applyAction(state, { type: 'placeSettlement', player: 1, vertex: vertex.adjacent[0] })).toThrow(RuleError);
  });

  it('does not change the state it was given', () => {
    const state = newGame(3);
    const before = JSON.stringify(state);
    applyAction(state, { type: 'placeSettlement', player: 0, vertex: 0 });
    expect(JSON.stringify(state)).toBe(before);
  });
});

describe('turns', () => {
  it('pays out resources for a roll and skips the robber hex', () => {
    let state = finishSetup(newGame(4));
    const building = state.buildings.findIndex((b) => b?.owner === 0);
    const hex = state.board.vertices[building].hexes.map((h) => state.board.hexes[h]).find((h) => h.number !== null)!;
    const before = RESOURCES.map((r) => state.players[0].resources[r]);
    const dice: [number, number] = hex.number! <= 7 ? [1, hex.number! - 1] : [6, hex.number! - 6];
    const rolled = applyAction(state, { type: 'rollDice', player: 0, dice });
    expect(rolled.phase).toBe('main');
    const gained = RESOURCES.reduce((n, r, i) => n + rolled.players[0].resources[r] - before[i], 0);
    expect(gained).toBeGreaterThanOrEqual(1);

    state = { ...state, robberHex: hex.id };
    const blocked = applyAction(state, { type: 'rollDice', player: 0, dice });
    const blockedGain = RESOURCES.reduce((n, r, i) => n + blocked.players[0].resources[r] - before[i], 0);
    expect(blockedGain).toBeLessThan(gained);
  });

  it('makes big hands discard half on a 7, then moves the robber', () => {
    let state = finishSetup(newGame(3));
    state.players[1].resources = { wood: 4, brick: 3, sheep: 2, wheat: 0, ore: 0 };
    state.bank.wood -= 4;
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [3, 4] });
    expect(state.phase).toBe('discard');
    expect(state.pendingDiscards[1]).toBe(4);
    expect(() => applyAction(state, { type: 'discard', player: 1, resources: { wood: 1 } })).toThrow(RuleError);
    state = applyAction(state, { type: 'discard', player: 1, resources: { wood: 4 } });
    expect(state.phase).toBe('robber');
    const moves = legalActions(state, 0);
    expect(moves.every((a) => a.type === 'moveRobber' && a.hex !== state.robberHex)).toBe(true);
    state = applyAction(state, moves[0]);
    expect(state.phase).toBe('main');
  });

  it('charges for building and rejects what cannot be afforded', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['endTurn']);
    const edge = state.board.edges.find((e) => state.roads[e.id] === null)!;
    expect(() => applyAction(state, { type: 'placeRoad', player: 0, edge: edge.id })).toThrow(RuleError);

    state.players[0].resources = { wood: 1, brick: 1, sheep: 0, wheat: 2, ore: 3 };
    const road = legalActions(state, 0).find((a) => a.type === 'placeRoad')!;
    state = applyAction(state, road);
    expect(state.players[0].resources.wood).toBe(0);
    const city = legalActions(state, 0).find((a) => a.type === 'buildCity')!;
    state = applyAction(state, city);
    expect(publicPoints(state, 0)).toBe(3);
    expect(state.players[0].settlementsLeft).toBe(4);
  });

  it('holds new development cards for a turn', () => {
    let state = finishSetup(newGame(2, { specialBuildPhase: false }));
    state.devDeck.push('knight');
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 0, brick: 0, sheep: 1, wheat: 1, ore: 1 };
    state = applyAction(state, { type: 'buyDevCard', player: 0 });
    expect(() => applyAction(state, { type: 'playKnight', player: 0 })).toThrow(RuleError);
    state = applyAction(state, { type: 'endTurn', player: 0 });
    state = applyAction(state, { type: 'rollDice', player: 1, dice: [1, 1] });
    state = applyAction(state, { type: 'endTurn', player: 1 });
    state = applyAction(state, { type: 'playKnight', player: 0 });
    expect(state.phase).toBe('robber');
    state = applyAction(state, legalActions(state, 0)[0]);
    expect(state.phase).toBe('roll');
    expect(state.players[0].knightsPlayed).toBe(1);
  });

  it('gives each other player a build phase when enabled', () => {
    let state = finishSetup(newGame(5));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    for (const p of state.players) p.resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state.players[2].resources = { wood: 1, brick: 1, sheep: 0, wheat: 0, ore: 0 };
    state = applyAction(state, { type: 'endTurn', player: 0 });
    // Only seat 2 can afford anything, so everyone else is skipped.
    expect(state.phase).toBe('specialBuild');
    expect(state.specialBuildQueue[0]).toBe(2);
    expect(() => applyAction(state, { type: 'bankTrade', player: 2, give: 'wood', want: 'ore' })).toThrow(RuleError);
    state = applyAction(state, legalActions(state, 2).find((a) => a.type === 'placeRoad')!);
    state = applyAction(state, { type: 'endTurn', player: 2 });
    expect(state.phase).toBe('roll');
    expect(state.currentPlayer).toBe(1);
  });
});

describe('balanced dice', () => {
  it('deals each of the 36 combinations once before repeating', () => {
    let state = finishSetup(newGame(2, { debugDice: false, dice: 'balanced', specialBuildPhase: false, discardLimit: 99 }));
    const sums: number[] = [];
    for (let i = 0; i < 72; i++) {
      state = applyAction(state, { type: 'rollDice', player: state.currentPlayer });
      sums.push(state.dice![0] + state.dice![1]);
      if (state.phase === 'robber') state = applyAction(state, legalActions(state, state.currentPlayer)[0]);
      state = applyAction(state, { type: 'endTurn', player: state.currentPlayer });
      if (state.phase === 'gameOver') break;
    }
    for (const half of [sums.slice(0, 36), sums.slice(36)]) {
      const count = (n: number) => half.filter((s) => s === n).length;
      expect([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(count)).toEqual([1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]);
    }
    expect('diceDeck' in viewFor(state, 0)).toBe(false);
  });
});

describe('trading', () => {
  it('trades with the bank at 4:1 and better with a port', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 4, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    // Start from a board with no ports so the starting spots cannot matter.
    for (const v of state.board.vertices) v.port = null;
    expect(bankRatio(state, 0, 'wood')).toBe(4);
    const traded = applyAction(state, { type: 'bankTrade', player: 0, give: 'wood', want: 'ore' });
    expect(traded.players[0].resources).toMatchObject({ wood: 0, ore: 1 });

    const home = state.board.vertices[state.buildings.findIndex((b) => b?.owner === 0)];
    home.port = 'any';
    expect(bankRatio(state, 0, 'wood')).toBe(3);
    home.port = 'wood';
    expect(bankRatio(state, 0, 'wood')).toBe(2);
    expect(bankRatio(state, 0, 'ore')).toBe(4);
    expect(bankRatio(state, 1, 'wood')).toBe(4);
  });

  it('swaps cards between players once an offer is accepted and confirmed', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 2, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state.players[1].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 1 };
    state.players[2].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    const offer: Action = { type: 'offerTrade', player: 0, give: { wood: 2 }, want: { ore: 1 } };
    state = applyAction(state, offer);
    expect(() => applyAction(state, { type: 'respondTrade', player: 2, accept: true })).toThrow(RuleError);
    expect(() => applyAction(state, { type: 'confirmTrade', player: 0, with: 1 })).toThrow(RuleError);
    state = applyAction(state, { type: 'respondTrade', player: 1, accept: true });
    state = applyAction(state, { type: 'confirmTrade', player: 0, with: 1 });
    expect(state.trade).toBeNull();
    expect(state.players[0].resources).toMatchObject({ wood: 0, ore: 1 });
    expect(state.players[1].resources).toMatchObject({ wood: 2, ore: 0 });
  });

  it('replaces an open offer with a changed one, and asks everyone again', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 2, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state.players[1].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 1 };
    state = applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 1 }, want: { ore: 1 }, to: [1] });
    state = applyAction(state, { type: 'respondTrade', player: 1, accept: false });
    state = applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 2 }, want: { ore: 1 }, to: [1] });
    expect(state.trade).toMatchObject({ give: { wood: 2 }, to: [1], responses: {}, counters: {} });
    state = applyAction(state, { type: 'respondTrade', player: 1, accept: true });
    state = applyAction(state, { type: 'confirmTrade', player: 0, with: 1 });
    expect(state.players[1].resources.wood).toBe(2);
  });

  it('takes an offer of cards for anything, which others answer with what they would give', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 2, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state.players[1].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 1 };
    state.players[2].resources = { wood: 0, brick: 0, sheep: 1, wheat: 0, ore: 0 };
    expect(() => applyAction(state, { type: 'offerTrade', player: 0, give: {}, want: {} })).toThrow(RuleError);
    state = applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 2 }, want: {} });
    expect(isOpenOffer(state.trade!)).toBe(true);
    // Nobody can say a plain yes to "anything".
    expect(legalActions(state, 1).some((a) => a.type === 'respondTrade' && a.accept)).toBe(false);
    expect(() => applyAction(state, { type: 'respondTrade', player: 1, accept: true })).toThrow(RuleError);
    state = applyAction(state, { type: 'counterTrade', player: 1, give: { ore: 1 }, want: { wood: 2 } });
    state = applyAction(state, { type: 'respondTrade', player: 2, accept: false });
    state = applyAction(state, { type: 'confirmTrade', player: 0, with: 1 });
    expect(state.players[0].resources).toMatchObject({ wood: 0, ore: 1 });
    expect(state.players[1].resources).toMatchObject({ wood: 2, ore: 0 });

    // The other way round: asking for a card and leaving the price open.
    state = applyAction(state, { type: 'offerTrade', player: 0, give: {}, want: { sheep: 1 } });
    state = applyAction(state, { type: 'counterTrade', player: 2, give: { sheep: 1 }, want: { ore: 1 } });
    state = applyAction(state, { type: 'confirmTrade', player: 0, with: 2 });
    expect(state.players[0].resources).toMatchObject({ sheep: 1, ore: 0 });
  });

  it('offers to chosen players only, and trades on a counter-offer when it is accepted', () => {
    let state = finishSetup(newGame(4));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources = { wood: 3, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state.players[1].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 1 };
    state.players[2].resources = { wood: 0, brick: 1, sheep: 0, wheat: 0, ore: 1 };
    state.players[3].resources = { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 5 };
    state = applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 1 }, want: { ore: 1 }, to: [2, 1, 2, 0, 99] });
    expect(state.trade!.to).toEqual([1, 2]);
    // Player 3 was not asked: nothing to answer, and no way to butt in.
    expect(legalActions(state, 3)).toEqual([]);
    expect(() => applyAction(state, { type: 'respondTrade', player: 3, accept: true })).toThrow(/not made to you/);
    expect(() => applyAction(state, { type: 'counterTrade', player: 3, give: { ore: 1 }, want: { wood: 2 } })).toThrow(RuleError);

    // Player 1 wants two wood for the ore; player 2 offers brick instead.
    expect(() => applyAction(state, { type: 'counterTrade', player: 1, give: { ore: 1 }, want: { wood: 1 } })).toThrow(/same as the offer/);
    expect(() => applyAction(state, { type: 'counterTrade', player: 1, give: { ore: 2 }, want: { wood: 1 } })).toThrow(/do not have/);
    state = applyAction(state, { type: 'counterTrade', player: 1, give: { ore: 1 }, want: { wood: 2 } });
    state = applyAction(state, { type: 'counterTrade', player: 2, give: { brick: 1 }, want: { wood: 1 } });
    expect(state.trade!.counters[1]).toEqual({
      give: { wood: 2, brick: 0, sheep: 0, wheat: 0, ore: 0 },
      want: { wood: 0, brick: 0, sheep: 0, wheat: 0, ore: 1 },
    });
    // Everyone asked has answered, so the table is waiting on the offering player alone.
    const confirms = legalActions(state, 0).filter((a) => a.type === 'confirmTrade');
    expect(confirms.map((a) => (a as { with: number }).with)).toEqual([1, 2]);

    // Changing your mind to a plain answer withdraws your counter.
    const declined = applyAction(state, { type: 'respondTrade', player: 2, accept: false });
    expect(declined.trade!.counters[2]).toBeUndefined();
    expect(() => applyAction(declined, { type: 'confirmTrade', player: 0, with: 2 })).toThrow(/not accepted/);

    state = applyAction(state, { type: 'confirmTrade', player: 0, with: 1 });
    expect(state.trade).toBeNull();
    expect(state.players[0].resources).toMatchObject({ wood: 1, ore: 1 });
    expect(state.players[1].resources).toMatchObject({ wood: 2, ore: 0 });
    expect(state.stats.playerTrades).toEqual([1, 1, 0, 0]);
  });

  it('offers to everyone when every other player is named', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    state.players[0].resources.wood = 1;
    const offered = applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 1 }, want: { ore: 1 }, to: [1, 2] });
    expect(offered.trade!.to).toBeNull();
    expect(() => applyAction(state, { type: 'offerTrade', player: 0, give: { wood: 1 }, want: { ore: 1 }, to: [0] })).toThrow(RuleError);
  });

  it('keeps the statistics shown at the end of the game', () => {
    let state = finishSetup(newGame(3));
    const total = (bags: Record<string, number>[]) => bags.reduce((n, bag) => n + Object.values(bag).reduce((a, b) => a + b, 0), 0);
    const held = total(state.players.map((p) => p.resources));
    // Find a total that pays somebody, and roll it.
    const number = state.board.hexes.find((h) => h.number && h.id !== state.robberHex && h.vertices.some((v) => state.buildings[v]))!.number!;
    const dice: [number, number] = number <= 7 ? [1, number - 1] : [6, number - 6];
    state = applyAction(state, { type: 'rollDice', player: 0, dice });
    expect(state.stats.rolls[number]).toBe(1);
    expect(total(state.stats.produced)).toBe(total(state.players.map((p) => p.resources)) - held);
    expect(total(state.stats.produced)).toBeGreaterThan(0);

    // A 7 with a big hand: the discard, the theft and the blocked hex are all counted.
    state = applyAction(state, { type: 'endTurn', player: 0 });
    state.players[0].resources = { wood: 8, brick: 0, sheep: 0, wheat: 0, ore: 0 };
    state = applyAction(state, { type: 'rollDice', player: 1, dice: [3, 4] });
    state = applyAction(state, { type: 'discard', player: 0, resources: { wood: 4 } });
    expect(state.stats.discarded).toEqual([4, 0, 0]);
    const steal = legalActions(state, 1).find((a) => a.type === 'moveRobber' && a.victim === 0)!;
    state = applyAction(state, steal);
    expect(state.stats.stolen[1][0]).toBe(1);
    const robbed = state.board.hexes[state.robberHex];
    if (robbed.number) {
      const d: [number, number] = robbed.number <= 7 ? [1, robbed.number - 1] : [6, robbed.number - 6];
      state = applyAction(state, { type: 'endTurn', player: 1 });
      state = applyAction(state, { type: 'rollDice', player: 2, dice: d });
      expect(state.stats.blocked[0]).toBeGreaterThan(0);
    }
  });

  it('can keep the bank secret until the game ends', () => {
    const state = finishSetup(newGame(3));
    expect(viewFor(state, 0).bank).toEqual(state.bank);
    expect(viewFor(state, 0, { hideBank: true })).toMatchObject({ bank: null, devDeckCount: null });
    const over = { ...state, phase: 'gameOver' as const, winner: 0 };
    expect(viewFor(over, 1, { hideBank: true }).bank).toEqual(state.bank);
  });

  it('upgrades a game saved before statistics existed', () => {
    const state = structuredClone(finishSetup(newGame(3))) as GameState;
    delete (state as Partial<GameState>).stats;
    expect(upgradeSavedState(state, 1)!.stats.rolls).toHaveLength(13);
    expect(upgradeSavedState(state, 0)).toBeNull();
  });

  it('lets a starting settlement be picked up and moved until its road is placed', () => {
    let state = newGame(3);
    const bank = { ...state.bank };
    const spots = legalActions(state, 0).filter((a) => a.type === 'placeSettlement');
    expect(() => applyAction(state, { type: 'takeBackSettlement', player: 0 })).toThrow(/no settlement to move/);
    state = applyAction(state, spots[0]);
    expect(() => applyAction(state, { type: 'takeBackSettlement', player: 1 })).toThrow(RuleError);
    expect(legalActions(state, 0).at(-1)).toEqual({ type: 'takeBackSettlement', player: 0 });
    state = applyAction(state, { type: 'takeBackSettlement', player: 0 });
    expect(state.buildings.filter(Boolean)).toHaveLength(0);
    expect(state.players[0].settlementsLeft).toBe(state.config.pieces.settlements);
    expect(state.setup).toEqual({ step: 'settlement', index: 0, lastVertex: null });
    // The same spots are open again, including the one just given up.
    expect(legalActions(state, 0).filter((a) => a.type === 'placeSettlement')).toHaveLength(spots.length);

    // Once the road is down it is the next player's turn and nothing can be moved.
    state = applyAction(state, spots[1]);
    state = applyAction(state, legalActions(state, 0)[0]);
    expect(() => applyAction(state, { type: 'takeBackSettlement', player: 0 })).toThrow(RuleError);

    // In the second round the settlement pays starting cards; taking it back returns them.
    while (state.setup!.index < 3) state = applyAction(state, legalActions(state, state.currentPlayer)[0]);
    const who = state.currentPlayer;
    const options = legalActions(state, who).filter((a) => a.type === 'placeSettlement');
    const paying = options.find((a) => {
      const next = applyAction(state, a);
      return Object.values(next.players[who].resources).some((n) => n > 0);
    })!;
    state = applyAction(state, paying);
    expect(state.bank).not.toEqual(bank);
    state = applyAction(state, { type: 'takeBackSettlement', player: who });
    expect(state.bank).toEqual(bank);
    expect(Object.values(state.players[who].resources).every((n) => n === 0)).toBe(true);
  });

  it('rejects malformed trade amounts', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    const bad = { type: 'offerTrade', player: 0, give: { wood: -1 }, want: { ore: 1.5 } } as Action;
    expect(() => applyAction(state, bad)).toThrow(RuleError);
  });
});

describe('longest road', () => {
  it('measures a chain and awards two points at five', () => {
    let state = finishSetup(newGame(3));
    state = applyAction(state, { type: 'rollDice', player: 0, dice: [1, 1] });
    const path = findPath(state, 6);
    const base = longestRoadLength(state, 0);
    for (let i = 0; i < 5; i++) state.roads[edgeBetween(state, path[i], path[i + 1])] = 0;
    state.players[0].roadsLeft -= 5;
    expect(longestRoadLength(state, 0)).toBeGreaterThanOrEqual(5);
    expect(base).toBeLessThan(5);

    // One more paid road triggers the recount.
    state.players[0].resources = { wood: 1, brick: 1, sheep: 0, wheat: 0, ore: 0 };
    state = applyAction(state, { type: 'placeRoad', player: 0, edge: edgeBetween(state, path[5], path[6]) });
    expect(state.longestRoad).toEqual({ owner: 0, length: 6 });
    expect(publicPoints(state, 0)).toBe(4);

    // An opponent's settlement in the middle cuts it in two.
    state.buildings[path[3]] = { owner: 1, type: 'settlement' };
    expect(longestRoadLength(state, 0)).toBe(3);
  });
});

describe('player views', () => {
  it('hides other hands, the deck and the random seed', () => {
    const state = finishSetup(newGame(4));
    const view = viewFor(state, 1);
    expect(view.players[1].resources).toBeDefined();
    expect(view.players[0].resources).toBeUndefined();
    expect(view.players[0].devCards).toBeUndefined();
    expect(view.players[0].resourceCount).toBeGreaterThanOrEqual(0);
    expect('devDeck' in view).toBe(false);
    expect('rng' in view).toBe(false);
    expect(view.devDeckCount).toBe(state.devDeck.length);
  });
});
