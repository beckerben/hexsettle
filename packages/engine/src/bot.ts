import {
  COSTS,
  bankRatio,
  canPlaceRoad,
  canPlaceSettlement,
  legalActions,
  longestRoadLength,
  publicPoints,
  tradeAddressees,
  isOpenOffer,
  type TradeOffer,
  type Action,
  type GameState,
} from './rules';
import { nextRandom } from './rng';
import { RESOURCES, TERRAIN_RESOURCE, bagTotal, emptyBag, type Resource, type ResourceBag } from './types';

/**
 * A rule-based computer player. It plays from what a person in its seat could
 * see: its own hand, the board, the bank and other players' card counts. It
 * never looks at another player's cards or at the deck.
 */

/**
 * How well a bot plays.
 * - easy: picks decent rather than best spots, skips some turns' building, never
 *   trades with players, and moves the robber at random.
 * - normal: the standard bot.
 * - hard: weighs starting spots more carefully, offers a second trade when the
 *   first fails, is wary of trading with the leader, and competes for the longest road.
 */
export type BotLevel = 'easy' | 'normal' | 'hard';
export const BOT_LEVELS: BotLevel[] = ['easy', 'normal', 'hard'];

/** What a bot remembers between moves. Keep one per bot seat. */
export interface BotMemo {
  level: BotLevel;
  /** State of the bot's own random numbers (used by the easy bot's looser choices). */
  rng: number;
  /** Turn on which it last offered a trade, and how many offers it has made that turn. */
  offerTurn: number;
  offers: number;
  /** When that offer was made (milliseconds), to give up on slow answers. */
  offeredAt: number;
  /** The turn the easy bot last decided whether to coast, and what it decided. */
  moodTurn: number;
  coasting: boolean;
}

export const newBotMemo = (level: BotLevel = 'normal', seed = 1): BotMemo => ({
  level,
  rng: seed | 0,
  offerTurn: -1,
  offers: 0,
  offeredAt: 0,
  moodTurn: -1,
  coasting: false,
});

const EASY_COAST_CHANCE = 0.3;
/** Early on, wood and brick build roads and settlements; sheep is the easiest to come by. */
const HARD_WEIGHTS: Record<Resource, number> = { wood: 1.1, brick: 1.1, sheep: 0.85, wheat: 1.1, ore: 1 };

/** One of the best few items, chosen at random: how the easy bot avoids always finding the top spot. */
function looseBest<T>(memo: BotMemo, items: T[], score: (item: T) => number, share = 0.4): T | undefined {
  const ranked = [...items].sort((a, b) => score(b) - score(a));
  const pool = ranked.slice(0, Math.max(1, Math.ceil(ranked.length * share)));
  return pool[Math.floor(nextRandom(memo) * pool.length)];
}

const OFFER_PATIENCE_MS = 18_000;
const ROAD_SEARCH_DEPTH = 3;

type Goal = keyof typeof COSTS;
type Of<T extends Action['type']> = Extract<Action, { type: T }>;

/** How often a number comes up, as dice combinations out of 36. */
const pips = (n: number | null) => (n === null ? 0 : 6 - Math.abs(7 - n));

function best<T>(items: T[], score: (item: T) => number): T | undefined {
  let top: T | undefined;
  let topScore = -Infinity;
  for (const item of items) {
    const s = score(item);
    if (s > topScore) {
      top = item;
      topScore = s;
    }
  }
  return top;
}

function myResourceKinds(state: GameState, me: number): Set<Resource> {
  const kinds = new Set<Resource>();
  state.buildings.forEach((b, v) => {
    if (b?.owner !== me) return;
    for (const h of state.board.vertices[v].hexes) {
      const r = TERRAIN_RESOURCE[state.board.hexes[h].terrain];
      if (r) kinds.add(r);
    }
  });
  return kinds;
}

/** How good a corner is to build on: production, variety, and a port. */
function vertexValue(state: GameState, vertexId: number, newKindsBonus?: Set<Resource>, careful = false): number {
  const vertex = state.board.vertices[vertexId];
  const kinds = new Set<Resource>();
  const numbers = new Set<number>();
  let value = 0;
  for (const h of vertex.hexes) {
    const hex = state.board.hexes[h];
    const r = TERRAIN_RESOURCE[hex.terrain];
    if (!r) continue;
    value += pips(hex.number) * (careful ? HARD_WEIGHTS[r] : 1);
    // Two hexes on the same number pay out together or not at all: a little riskier.
    if (careful && numbers.has(hex.number!)) value -= 0.6;
    numbers.add(hex.number!);
    kinds.add(r);
  }
  value += kinds.size * 1.2;
  if (vertex.port) value += careful && vertex.port !== 'any' && kinds.has(vertex.port) ? 2 : 1;
  if (newKindsBonus) for (const r of kinds) if (!newKindsBonus.has(r)) value += careful ? 2 : 1.5;
  return value;
}

/** The road that most lengthens the bot's longest road, if it is in a race for that award. */
function roadForAward(state: GameState, me: number, legal: Action[]): Action | null {
  const lengths = state.players.map((p) => longestRoadLength(state, p.id));
  const mine = lengths[me];
  const rival = Math.max(0, ...lengths.filter((_, id) => id !== me));
  const holder = state.longestRoad.owner;
  // Worth it when close to taking the award, or when holding it with someone close behind.
  const chasing = holder !== me && mine >= 2 && mine + 3 >= Math.max(5, rival + (holder === null ? 0 : 1));
  const defending = holder === me && rival >= mine - 1;
  if (!chasing && !defending) return null;
  let pick: Action | null = null;
  let top = mine;
  for (const a of legal) {
    if (a.type !== 'placeRoad') continue;
    const roads = [...state.roads];
    roads[a.edge] = me;
    const length = longestRoadLength({ ...state, roads }, me);
    if (length > top) {
      top = length;
      pick = a;
    }
  }
  return pick;
}

const isOpenSpot = (state: GameState, v: number, me: number) => canPlaceSettlement(state, v, me, false);

/**
 * The road to build next when heading for a new settlement spot: the first
 * step of the shortest path to the best open corner within a few roads.
 */
function roadToward(state: GameState, me: number): number | null {
  const { board, roads, buildings } = state;
  const seen = new Map<number, number>();
  let frontier: { vertex: number; first: number }[] = [];
  let bestEdge: number | null = null;
  let bestScore = -Infinity;

  const visit = (vertex: number, first: number, depth: number, next: typeof frontier) => {
    if ((seen.get(vertex) ?? Infinity) <= depth) return;
    seen.set(vertex, depth);
    if (isOpenSpot(state, vertex, me)) {
      const score = vertexValue(state, vertex) - 1.5 * depth;
      if (score > bestScore) {
        bestScore = score;
        bestEdge = first;
      }
    }
    const blocker = buildings[vertex];
    if (!blocker || blocker.owner === me) next.push({ vertex, first });
  };

  for (const edge of board.edges) {
    if (!canPlaceRoad(state, edge.id, me)) continue;
    for (const v of edge.vertices) visit(v, edge.id, 1, frontier);
  }
  for (let depth = 2; depth <= ROAD_SEARCH_DEPTH; depth++) {
    const next: typeof frontier = [];
    for (const { vertex, first } of frontier) {
      for (const e of board.vertices[vertex].edges) {
        if (roads[e] !== null || e === first) continue;
        const [a, b] = board.edges[e].vertices;
        visit(a === vertex ? b : a, first, depth, next);
      }
    }
    frontier = next;
  }
  return bestEdge;
}

function missing(hand: ResourceBag, cost: Partial<ResourceBag>): number {
  let n = 0;
  for (const r of RESOURCES) n += Math.max(0, (cost[r] ?? 0) - hand[r]);
  return n;
}

/** What the bot is saving for: the feasible build it is closest to affording. */
/** How much closer a development card must be than a building before the bot saves for it instead. */
const DEV_CARD_RELUCTANCE: Record<BotLevel, number> = { easy: 1.5, normal: 1.5, hard: 0.5 };

function pickGoal(state: GameState, me: number, level: BotLevel = 'normal'): Goal | null {
  const p = state.players[me];
  const hasSpot = state.board.vertices.some((v) => canPlaceSettlement(state, v.id, me, true));
  const hasSettlement = state.buildings.some((b) => b?.owner === me && b.type === 'settlement');
  const options: [Goal, boolean, number][] = [
    ['settlement', p.settlementsLeft > 0 && hasSpot, 0],
    ['city', p.citiesLeft > 0 && hasSettlement, 0],
    ['road', p.roadsLeft > 0 && p.settlementsLeft > 0 && !hasSpot && roadToward(state, me) !== null, 0],
    // Development cards are the fallback, so they need to be closer. In testing, a bot that
    // buys them more readily (knights, hidden points, largest army) won noticeably more often.
    ['devCard', state.devDeck.length > 0, DEV_CARD_RELUCTANCE[level]],
  ];
  let goal: Goal | null = null;
  let bestScore = Infinity;
  for (const [name, feasible, bias] of options) {
    if (!feasible) continue;
    const score = missing(p.resources, COSTS[name]) + bias;
    if (score < bestScore) {
      bestScore = score;
      goal = name;
    }
  }
  return goal;
}

/** Cards held beyond what the goal needs. */
function surplus(hand: ResourceBag, goal: Goal | null): ResourceBag {
  const cost: Partial<ResourceBag> = goal ? COSTS[goal] : {};
  const out = emptyBag();
  for (const r of RESOURCES) out[r] = Math.max(0, hand[r] - (cost[r] ?? 0));
  return out;
}

function deficits(hand: ResourceBag, goal: Goal | null): ResourceBag {
  const cost: Partial<ResourceBag> = goal ? COSTS[goal] : {};
  const out = emptyBag();
  for (const r of RESOURCES) out[r] = Math.max(0, (cost[r] ?? 0) - hand[r]);
  return out;
}

function chooseDiscard(state: GameState, me: number, memo: BotMemo): Action {
  const hand = { ...state.players[me].resources };
  const goal = pickGoal(state, me, memo.level);
  const resources = emptyBag();
  for (let i = 0; i < state.pendingDiscards[me]; i++) {
    const spare = surplus(hand, goal);
    // Shed spare cards first; once only goal cards are left, shed the commonest.
    const r =
      bagTotal(spare) > 0
        ? RESOURCES.reduce((a, b) => (spare[b] > spare[a] ? b : a))
        : RESOURCES.reduce((a, b) => (hand[b] > hand[a] ? b : a));
    hand[r] -= 1;
    resources[r] += 1;
  }
  return { type: 'discard', player: me, resources };
}

function chooseRobberMove(state: GameState, me: number, moves: Of<'moveRobber'>[], memo: BotMemo): Action {
  if (memo.level === 'easy') return moves[Math.floor(nextRandom(memo) * moves.length)];
  const target = state.config.victoryPoints;
  const hexScore = (hexId: number) => {
    const hex = state.board.hexes[hexId];
    let score = 0;
    for (const v of hex.vertices) {
      const b = state.buildings[v];
      if (!b) continue;
      const weight = pips(hex.number) * (b.type === 'city' ? 2 : 1);
      // Never block yourself; lean on whoever is ahead.
      score += b.owner === me ? -3 * weight : weight * (1 + publicPoints(state, b.owner) / target);
    }
    return score;
  };
  return best(moves, (m) => hexScore(m.hex) + (m.victim === undefined ? 0 : publicPoints(state, m.victim) / 10))!;
}

function chooseBuild(state: GameState, me: number, legal: Action[], goal: Goal | null, memo: BotMemo): Action | null {
  const p = state.players[me];
  const careful = memo.level === 'hard';
  const choose = <T,>(items: T[], score: (item: T) => number) =>
    memo.level === 'easy' ? looseBest(memo, items, score, 0.6)! : best(items, score)!;
  const cities = legal.filter((a): a is Of<'buildCity'> => a.type === 'buildCity');
  if (cities.length > 0) return choose(cities, (a) => vertexValue(state, a.vertex, undefined, careful));
  const settlements = legal.filter((a): a is Of<'placeSettlement'> => a.type === 'placeSettlement');
  if (settlements.length > 0) return choose(settlements, (a) => vertexValue(state, a.vertex, undefined, careful));
  if (goal === 'road') {
    const edge = roadToward(state, me);
    const road = legal.find((a) => a.type === 'placeRoad' && a.edge === edge);
    if (road) return road;
  }
  if (careful && p.roadsLeft > 2) {
    // Spare wood and brick go into the longest-road race, never the cards the goal needs.
    const spare = surplus(p.resources, goal === 'road' ? null : goal);
    if (spare.wood >= 1 && spare.brick >= 1) {
      const road = roadForAward(state, me, legal);
      if (road) return road;
    }
  }
  const buy = legal.find((a) => a.type === 'buyDevCard');
  // Buy when that is the plan, or to avoid sitting on a hand a 7 would halve.
  if (buy && (goal === 'devCard' || goal === null || bagTotal(p.resources) > state.config.discardLimit)) return buy;
  return null;
}

function chooseDevCard(state: GameState, me: number, legal: Action[], goal: Goal | null): Action | null {
  const p = state.players[me];
  const knight = legal.find((a) => a.type === 'playKnight');
  if (knight) return knight;
  const roadBuilding = legal.find((a) => a.type === 'playRoadBuilding');
  if (roadBuilding && p.roadsLeft >= 2 && roadToward(state, me) !== null) return roadBuilding;

  const cost: Partial<ResourceBag> = goal ? COSTS[goal] : {};
  const before = missing(p.resources, cost);
  const plenty = legal.filter((a): a is Of<'playYearOfPlenty'> => a.type === 'playYearOfPlenty');
  if (plenty.length > 0 && before > 0) {
    const after = (a: Of<'playYearOfPlenty'>) => {
      const hand = { ...p.resources };
      for (const r of a.resources) hand[r] += 1;
      return missing(hand, cost);
    };
    const pick = best(plenty, (a) => -after(a))!;
    if (after(pick) < before) return pick;
  }

  if (legal.some((a) => a.type === 'playMonopoly')) {
    // The bank and your own hand are public knowledge, so this count is fair play.
    const heldByOthers = (r: Resource) => state.config.bankPerResource - state.bank[r] - p.resources[r];
    const need = deficits(p.resources, goal);
    const r = best([...RESOURCES], (x) => heldByOthers(x) + (need[x] > 0 ? 2 : 0))!;
    if (heldByOthers(r) >= 4 || (need[r] > 0 && heldByOthers(r) >= 2)) {
      return { type: 'playMonopoly', player: me, resource: r };
    }
  }
  return null;
}

function chooseBankTrade(state: GameState, me: number, legal: Action[], goal: Goal | null): Action | null {
  const hand = state.players[me].resources;
  const need = deficits(hand, goal);
  if (bagTotal(need) === 0) return null;
  const spare = surplus(hand, goal);
  const gives = RESOURCES.filter((r) => spare[r] >= bankRatio(state, me, r));
  const wants = RESOURCES.filter((r) => need[r] > 0 && state.bank[r] > 0);
  if (gives.length === 0 || wants.length === 0) return null;
  const give = best(gives, (r) => spare[r])!;
  const want = best(wants, (r) => need[r])!;
  return legal.find((a) => a.type === 'bankTrade' && a.give === give && a.want === want) ?? null;
}

function answerTrade(state: GameState, me: number, legal: Action[], memo: BotMemo): Action {
  const trade = state.trade!;
  const decline: Action = { type: 'respondTrade', player: me, accept: false };
  const open = isOpenOffer(trade);
  if (!open && !legal.some((a) => a.type === 'respondTrade' && a.accept)) return decline;
  // Do not feed someone who is about to win.
  const theirs = publicPoints(state, trade.from);
  if (theirs >= state.config.victoryPoints - 2) return decline;
  if (memo.level === 'hard') {
    // Nor the clear leader in the second half of the game.
    const others = state.players.filter((p) => p.id !== trade.from).map((p) => publicPoints(state, p.id));
    if (theirs >= state.config.victoryPoints / 2 + 1 && theirs > Math.max(...others)) return decline;
  }
  if (memo.level === 'easy' && nextRandom(memo) < 0.5) return decline;
  const goal = pickGoal(state, me, memo.level);
  if (!goal) return decline;
  const hand = state.players[me].resources;
  if (open) return answerOpenOffer(trade, me, hand, goal) ?? decline;
  const after = { ...hand };
  for (const r of RESOURCES) after[r] += trade.give[r] - trade.want[r];
  const helps = missing(after, COSTS[goal]) < missing(hand, COSTS[goal]);
  return helps ? { type: 'respondTrade', player: me, accept: true } : decline;
}

/** One side of the offer is "anything": name a price that helps, or pass. */
function answerOpenOffer(trade: TradeOffer, me: number, hand: ResourceBag, goal: Goal): Action | null {
  const need = deficits(hand, goal);
  const spare = surplus(hand, goal);
  if (bagTotal(trade.want) === 0) {
    // They give these cards and ask what for. Worth a spare card if the cards bring the goal closer.
    const after = { ...hand };
    for (const r of RESOURCES) after[r] += trade.give[r];
    if (missing(after, COSTS[goal]) >= missing(hand, COSTS[goal])) return null;
    const pay = best(RESOURCES.filter((r) => spare[r] > 0 && trade.give[r] === 0), (r) => spare[r]);
    if (!pay) return null;
    return { type: 'counterTrade', player: me, give: { [pay]: 1 }, want: trade.give };
  }
  // They want these cards and ask what for. Only spare ones are for sale, for a card the goal needs.
  if (RESOURCES.some((r) => trade.want[r] > spare[r])) return null;
  const ask = best(RESOURCES.filter((r) => need[r] > 0 && trade.want[r] === 0), (r) => need[r]);
  if (!ask) return null;
  return { type: 'counterTrade', player: me, give: trade.want, want: { [ask]: Math.min(need[ask], bagTotal(trade.want)) } };
}

function runOwnTrade(state: GameState, me: number, legal: Action[], memo: BotMemo, now: number): Action | null {
  const trade = state.trade!;
  const goal = pickGoal(state, me, memo.level);
  const hand = state.players[me].resources;
  // Someone who answered with other terms is only a taker if those terms still help.
  const worthIt = (partner: number): boolean => {
    const counter = trade.counters[partner];
    if (!counter) return true;
    if (!goal || publicPoints(state, partner) >= state.config.victoryPoints - 2) return false;
    const after = { ...hand };
    for (const r of RESOURCES) after[r] += counter.want[r] - counter.give[r];
    return missing(after, COSTS[goal]) < missing(hand, COSTS[goal]);
  };
  const takers = legal.filter((a): a is Of<'confirmTrade'> => a.type === 'confirmTrade' && worthIt(a.with));
  if (takers.length > 0) return best(takers, (a) => -publicPoints(state, a.with))!;
  const everyoneAnswered = tradeAddressees(state).every((id) => trade.responses[id] !== undefined);
  if (everyoneAnswered || now - memo.offeredAt > OFFER_PATIENCE_MS) return { type: 'cancelTrade', player: me };
  return null;
}

function chooseOffer(state: GameState, me: number, memo: BotMemo, goal: Goal | null, now: number): Action | null {
  if (memo.level === 'easy' || state.players.length < 2) return null;
  if (memo.offerTurn !== state.turnNumber) {
    memo.offerTurn = state.turnNumber;
    memo.offers = 0;
  }
  if (memo.offers >= (memo.level === 'hard' ? 2 : 1)) return null;
  const hand = state.players[me].resources;
  const need = deficits(hand, goal);
  const spare = surplus(hand, goal);
  if (bagTotal(need) === 0 || bagTotal(spare) === 0) return null;
  const give = best([...RESOURCES], (r) => spare[r])!;
  const want = best([...RESOURCES], (r) => need[r])!;
  // A second offer has to be sweeter than the one everybody just turned down.
  const amount = memo.offers === 0 ? 1 : 2;
  if (spare[give] < amount) return null;
  memo.offers += 1;
  memo.offeredAt = now;
  return { type: 'offerTrade', player: me, give: { [give]: amount }, want: { [want]: 1 } };
}

function chooseSetup(state: GameState, me: number, legal: Action[], memo: BotMemo): Action {
  const setup = state.setup!;
  if (setup.step === 'settlement') {
    const kinds = myResourceKinds(state, me);
    const spots = legal.filter((a): a is Of<'placeSettlement'> => a.type === 'placeSettlement');
    const score = (a: Of<'placeSettlement'>) => vertexValue(state, a.vertex, kinds, memo.level === 'hard');
    return memo.level === 'easy' ? looseBest(memo, spots, score, 0.35)! : best(spots, score)!;
  }
  // Point the road at the best corner two steps away, where a settlement could go later.
  const roads = legal.filter((a): a is Of<'placeRoad'> => a.type === 'placeRoad');
  const from = setup.lastVertex!;
  return best(roads, (a) => {
    const [x, y] = state.board.edges[a.edge].vertices;
    const mid = x === from ? y : x;
    let top = 0;
    for (const w of state.board.vertices[mid].adjacent) {
      if (w !== from && isOpenSpot(state, w, me)) top = Math.max(top, vertexValue(state, w));
    }
    return top;
  })!;
}

/**
 * The bot's next move, or null when it has nothing to do yet (it is waiting
 * for answers to a trade it offered, or it is not its turn). `now` is the
 * current time in milliseconds and only matters for giving up on an offer.
 */
export function botAction(state: GameState, me: number, memo: BotMemo, now = 0): Action | null {
  const legal = legalActions(state, me);
  if (legal.length === 0) return null;
  const end = legal.find((a) => a.type === 'endTurn') ?? null;

  switch (state.phase) {
    case 'setup':
      return chooseSetup(state, me, legal, memo);

    case 'roll': {
      const blocked = state.board.hexes[state.robberHex].vertices.some((v) => state.buildings[v]?.owner === me);
      const knight = legal.find((a) => a.type === 'playKnight');
      return blocked && knight ? knight : { type: 'rollDice', player: me };
    }

    case 'discard':
      return chooseDiscard(state, me, memo);

    case 'robber':
      return chooseRobberMove(state, me, legal.filter((a): a is Of<'moveRobber'> => a.type === 'moveRobber'), memo);

    case 'specialBuild':
      return chooseBuild(state, me, legal, pickGoal(state, me, memo.level), memo) ?? end;

    case 'main': {
      if (state.currentPlayer !== me) return answerTrade(state, me, legal, memo);
      if (state.freeRoads > 0) {
        const edge = roadToward(state, me);
        return legal.find((a) => a.type === 'placeRoad' && a.edge === edge) ?? legal[0];
      }
      if (state.trade?.from === me) return runOwnTrade(state, me, legal, memo, now);
      const goal = pickGoal(state, me, memo.level);
      if (memo.level === 'easy') {
        // Some turns the easy bot just rolls and passes, unless its hand is big enough to lose to a 7.
        if (memo.moodTurn !== state.turnNumber) {
          memo.moodTurn = state.turnNumber;
          memo.coasting = nextRandom(memo) < EASY_COAST_CHANCE;
        }
        const hand = bagTotal(state.players[me].resources);
        if (memo.coasting && hand <= state.config.discardLimit) return end;
        return (
          legal.find((a) => a.type === 'playKnight') ??
          chooseBuild(state, me, legal, goal, memo) ??
          (hand > state.config.discardLimit ? chooseBankTrade(state, me, legal, goal) : null) ??
          end
        );
      }
      return (
        chooseDevCard(state, me, legal, goal) ??
        chooseBuild(state, me, legal, goal, memo) ??
        chooseBankTrade(state, me, legal, goal) ??
        chooseOffer(state, me, memo, goal, now) ??
        end
      );
    }

    default:
      return null;
  }
}
