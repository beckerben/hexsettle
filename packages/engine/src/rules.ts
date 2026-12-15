import { generateBoard, type Board } from './board';
import { validateConfig, type GameConfig } from './config';
import { nextRandom, randInt, shuffle } from './rng';
import {
  DEV_CARDS,
  RESOURCES,
  TERRAIN_RESOURCE,
  bagTotal,
  emptyBag,
  hasAll,
  isResource,
  type DevCard,
  type Resource,
  type ResourceBag,
} from './types';

export class RuleError extends Error {}

/**
 * Bump this whenever the shape of GameState (or of anything inside it: the board, the config,
 * a player) changes. The server saves games to disk and throws away any saved with a different
 * number, because loading an old shape into new rules would fail in ways that are hard to see.
 */
export const STATE_VERSION = 2;

export interface PlayerState {
  id: number;
  resources: ResourceBag;
  /** Cards that may be played (victory point cards also sit here). */
  devCards: DevCard[];
  /** Cards bought this turn, which cannot be played until the next one. */
  newDevCards: DevCard[];
  knightsPlayed: number;
  roadsLeft: number;
  settlementsLeft: number;
  citiesLeft: number;
}

export interface Building {
  owner: number;
  type: 'settlement' | 'city';
}

export interface TradeTerms {
  give: ResourceBag;
  want: ResourceBag;
}

export interface TradeOffer extends TradeTerms {
  from: number;
  /** Seats the offer is made to. Null means everyone else at the table. */
  to: number[] | null;
  /** Player id to accepted (true) or declined (false). Missing means no answer yet. */
  responses: Record<number, boolean>;
  /**
   * Different terms proposed back by a player, keyed by that player. Written from the offering
   * player's side, like the offer itself: `give` is what the offering player would hand over.
   */
  counters: Record<number, TradeTerms>;
}

/** Running totals for the summary shown when the game ends. Everything here is public knowledge. */
export interface GameStats {
  /** How often each total was rolled; the index is the total (2 to 12). */
  rolls: number[];
  /** Cards each player received from dice rolls. */
  produced: ResourceBag[];
  /** Cards each player missed because the robber sat on the hex. */
  blocked: number[];
  /** stolen[thief][victim]: cards taken with the robber. */
  stolen: number[][];
  /** Cards each player gave up to a 7. */
  discarded: number[];
  bankTrades: number[];
  playerTrades: number[];
}

export function emptyStats(playerCount: number): GameStats {
  const zeros = () => Array<number>(playerCount).fill(0);
  return {
    rolls: Array<number>(13).fill(0),
    produced: Array.from({ length: playerCount }, emptyBag),
    blocked: zeros(),
    stolen: Array.from({ length: playerCount }, zeros),
    discarded: zeros(),
    bankTrades: zeros(),
    playerTrades: zeros(),
  };
}

export type Phase = 'setup' | 'roll' | 'discard' | 'robber' | 'main' | 'specialBuild' | 'gameOver';

export interface GameState {
  config: GameConfig;
  board: Board;
  players: PlayerState[];
  /** Indexed by vertex id. */
  buildings: (Building | null)[];
  /** Indexed by edge id; the owning player or null. */
  roads: (number | null)[];
  robberHex: number;
  bank: ResourceBag;
  devDeck: DevCard[];
  phase: Phase;
  currentPlayer: number;
  turnNumber: number;
  setup: { step: 'settlement' | 'road'; index: number; lastVertex: number | null } | null;
  dice: [number, number] | null;
  /** Player id to number of cards still owed after a 7. */
  pendingDiscards: Record<number, number>;
  /** Phase to return to once the robber has been moved. */
  robberReturnPhase: 'roll' | 'main';
  /** Free roads still to place from a road building card. */
  freeRoads: number;
  devCardPlayed: boolean;
  trade: TradeOffer | null;
  /** Players still to take their build-only phase; the first one is acting. */
  specialBuildQueue: number[];
  longestRoad: { owner: number | null; length: number };
  largestArmy: { owner: number | null; size: number };
  winner: number | null;
  /** Rolls still to come when dice are balanced: numbers 0 to 35, one per two-dice combination. */
  diceDeck: number[];
  stats: GameStats;
  rng: number;
}

export type Action =
  | { type: 'placeSettlement'; player: number; vertex: number }
  | { type: 'placeRoad'; player: number; edge: number }
  /** During setup: pick the settlement just placed back up, to put it somewhere else. Not allowed once its road is down. */
  | { type: 'takeBackSettlement'; player: number }
  | { type: 'buildCity'; player: number; vertex: number }
  | { type: 'rollDice'; player: number; dice?: [number, number] }
  | { type: 'discard'; player: number; resources: Partial<ResourceBag> }
  | { type: 'moveRobber'; player: number; hex: number; victim?: number }
  | { type: 'buyDevCard'; player: number }
  | { type: 'playKnight'; player: number }
  | { type: 'playRoadBuilding'; player: number }
  | { type: 'playYearOfPlenty'; player: number; resources: [Resource, Resource] }
  | { type: 'playMonopoly'; player: number; resource: Resource }
  | { type: 'bankTrade'; player: number; give: Resource; want: Resource }
  | { type: 'offerTrade'; player: number; give: Partial<ResourceBag>; want: Partial<ResourceBag>; to?: number[] }
  | { type: 'respondTrade'; player: number; accept: boolean }
  /** Answer an offer with different terms: what the answering player would give and want. */
  | { type: 'counterTrade'; player: number; give: Partial<ResourceBag>; want: Partial<ResourceBag> }
  | { type: 'confirmTrade'; player: number; with: number }
  | { type: 'cancelTrade'; player: number }
  | { type: 'endTurn'; player: number };

export const COSTS = {
  road: { wood: 1, brick: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  devCard: { sheep: 1, wheat: 1, ore: 1 },
} satisfies Record<string, Partial<ResourceBag>>;

const LONGEST_ROAD_MIN = 5;
const LARGEST_ARMY_MIN = 3;
const FRIENDLY_ROBBER_POINTS = 3;

// ---------------------------------------------------------------------------
// Setup

export function createGame(config: GameConfig): GameState {
  validateConfig(config);
  const rng = { rng: config.seed | 0 };
  const board = generateBoard(config.mapRows, config.numberPlacement, rng, config.mapStyle);
  const devDeck: DevCard[] = [];
  for (const card of DEV_CARDS) for (let i = 0; i < config.devDeck[card]; i++) devDeck.push(card);
  shuffle(rng, devDeck);

  const bank = emptyBag();
  for (const r of RESOURCES) bank[r] = config.bankPerResource;

  const players: PlayerState[] = [];
  for (let id = 0; id < config.playerCount; id++) {
    players.push({
      id,
      resources: emptyBag(),
      devCards: [],
      newDevCards: [],
      knightsPlayed: 0,
      roadsLeft: config.pieces.roads,
      settlementsLeft: config.pieces.settlements,
      citiesLeft: config.pieces.cities,
    });
  }

  const desert = board.hexes.find((h) => h.terrain === 'desert');
  return {
    config,
    board,
    players,
    buildings: board.vertices.map(() => null),
    roads: board.edges.map(() => null),
    robberHex: desert ? desert.id : 0,
    bank,
    devDeck,
    phase: 'setup',
    currentPlayer: 0,
    turnNumber: 0,
    setup: { step: 'settlement', index: 0, lastVertex: null },
    dice: null,
    pendingDiscards: {},
    robberReturnPhase: 'main',
    freeRoads: 0,
    devCardPlayed: false,
    trade: null,
    specialBuildQueue: [],
    longestRoad: { owner: null, length: 0 },
    largestArmy: { owner: null, size: 0 },
    winner: null,
    diceDeck: [],
    stats: emptyStats(config.playerCount),
    rng: rng.rng,
  };
}

/**
 * Bring a game saved by an earlier version up to the current shape, or return null when that
 * is not possible. Changes the object it is given.
 */
export function upgradeSavedState(state: GameState, fromVersion: number): GameState | null {
  if (fromVersion === STATE_VERSION) return state;
  if (fromVersion !== 1) return null;
  // Version 2 added statistics (counted from here on) and offers to chosen players with counter-offers.
  state.stats ??= emptyStats(state.players.length);
  if (state.trade) {
    state.trade.to ??= null;
    state.trade.counters ??= {};
  }
  return state;
}

/** Setup goes round the table once, then back again in reverse. */
function setupPlayer(index: number, playerCount: number): number {
  return index < playerCount ? index : 2 * playerCount - 1 - index;
}

// ---------------------------------------------------------------------------
// Queries

export function publicPoints(state: GameState, playerId: number): number {
  const p = state.players[playerId];
  const { pieces } = state.config;
  let points = pieces.settlements - p.settlementsLeft + 2 * (pieces.cities - p.citiesLeft);
  if (state.longestRoad.owner === playerId) points += 2;
  if (state.largestArmy.owner === playerId) points += 2;
  return points;
}

export function totalPoints(state: GameState, playerId: number): number {
  const p = state.players[playerId];
  const hidden = [...p.devCards, ...p.newDevCards].filter((c) => c === 'victoryPoint').length;
  return publicPoints(state, playerId) + hidden;
}

/** Cards of `give` needed for one card from the bank: 2, 3 or 4. */
export function bankRatio(
  state: Pick<GameState, 'board' | 'buildings'>,
  playerId: number,
  give: Resource,
): number {
  let ratio = 4;
  for (const v of state.board.vertices) {
    if (v.port === null || state.buildings[v.id]?.owner !== playerId) continue;
    if (v.port === give) return 2;
    if (v.port === 'any') ratio = 3;
  }
  return ratio;
}

export function canPlaceSettlement(state: GameState, vertexId: number, playerId: number, needsRoad: boolean): boolean {
  const vertex = state.board.vertices[vertexId];
  if (!vertex || state.buildings[vertexId]) return false;
  if (vertex.adjacent.some((a) => state.buildings[a])) return false;
  if (needsRoad && !vertex.edges.some((e) => state.roads[e] === playerId)) return false;
  return true;
}

export function canPlaceRoad(state: GameState, edgeId: number, playerId: number): boolean {
  const edge = state.board.edges[edgeId];
  if (!edge || state.roads[edgeId] !== null) return false;
  return edge.vertices.some((v) => {
    const building = state.buildings[v];
    if (building) return building.owner === playerId;
    return state.board.vertices[v].edges.some((e) => e !== edgeId && state.roads[e] === playerId);
  });
}

/** Length of a player's longest unbroken road. Opponents' buildings break it. */
export function longestRoadLength(state: Pick<GameState, 'board' | 'roads' | 'buildings'>, playerId: number): number {
  const { board, roads, buildings } = state;
  const owned = board.edges.filter((e) => roads[e.id] === playerId);
  if (owned.length === 0) return 0;
  const used = new Set<number>();
  const walk = (vertexId: number): number => {
    let best = 0;
    for (const e of board.vertices[vertexId].edges) {
      if (roads[e] !== playerId || used.has(e)) continue;
      const [a, b] = board.edges[e].vertices;
      const next = a === vertexId ? b : a;
      const blocker = buildings[next];
      used.add(e);
      const length = 1 + (blocker && blocker.owner !== playerId ? 0 : walk(next));
      used.delete(e);
      if (length > best) best = length;
    }
    return best;
  };
  let best = 0;
  const starts = new Set(owned.flatMap((e) => e.vertices));
  for (const v of starts) best = Math.max(best, walk(v));
  return best;
}

function robberHexAllowed(state: GameState, hexId: number, playerId: number): boolean {
  if (hexId === state.robberHex || !state.board.hexes[hexId]) return false;
  if (!state.config.friendlyRobber) return true;
  return !state.board.hexes[hexId].vertices.some((v) => {
    const b = state.buildings[v];
    return b && b.owner !== playerId && publicPoints(state, b.owner) < FRIENDLY_ROBBER_POINTS;
  });
}

function robberHexes(state: GameState, playerId: number): number[] {
  const allowed = state.board.hexes.filter((h) => robberHexAllowed(state, h.id, playerId)).map((h) => h.id);
  if (allowed.length > 0) return allowed;
  // Friendly robber left nowhere to go, so fall back to any other hex.
  return state.board.hexes.filter((h) => h.id !== state.robberHex).map((h) => h.id);
}

function robberVictims(state: GameState, hexId: number, playerId: number): number[] {
  const victims = new Set<number>();
  for (const v of state.board.hexes[hexId].vertices) {
    const b = state.buildings[v];
    if (b && b.owner !== playerId && bagTotal(state.players[b.owner].resources) > 0) victims.add(b.owner);
  }
  return [...victims];
}

/**
 * An offer with one side left as "anything": the offering player names what they give (or what
 * they want) and the others say what they would trade for it. Nobody can simply accept one;
 * each answer is a counter-offer.
 */
export function isOpenOffer(trade: TradeTerms): boolean {
  return bagTotal(trade.give) === 0 || bagTotal(trade.want) === 0;
}

/** The seats an open offer was made to. */
export function tradeAddressees(state: { trade: TradeOffer | null; players: { id: number }[] }): number[] {
  const trade = state.trade;
  if (!trade) return [];
  return state.players.map((p) => p.id).filter((id) => id !== trade.from && (trade.to === null || trade.to.includes(id)));
}

/** Who may act right now. During an open trade, players yet to answer come first. */
export function actingPlayers(state: GameState): number[] {
  switch (state.phase) {
    case 'gameOver':
      return [];
    case 'discard':
      return Object.keys(state.pendingDiscards).map(Number);
    case 'specialBuild':
      return state.specialBuildQueue.slice(0, 1);
    case 'main': {
      if (!state.trade) return [state.currentPlayer];
      const waiting = tradeAddressees(state).filter((id) => state.trade!.responses[id] === undefined);
      return [...waiting, state.currentPlayer];
    }
    default:
      return [state.currentPlayer];
  }
}

// ---------------------------------------------------------------------------
// Applying actions

function cloneState(state: GameState): GameState {
  const { board, config, ...rest } = state;
  return { ...structuredClone(rest), board, config };
}

/** Returns the state after `action`, or throws RuleError. The input is not changed. */
export function applyAction(prev: GameState, action: Action): GameState {
  const state = cloneState(prev);
  apply(state, action);
  return state;
}

function fail(message: string): never {
  throw new RuleError(message);
}

function getPlayer(state: GameState, id: unknown): PlayerState {
  if (!Number.isInteger(id) || !state.players[id as number]) fail('Unknown player');
  return state.players[id as number];
}

function cleanBag(input: unknown): ResourceBag {
  const bag = emptyBag();
  if (typeof input !== 'object' || input === null) fail('Expected a set of resources');
  for (const r of RESOURCES) {
    const n = (input as Record<string, unknown>)[r] ?? 0;
    if (!Number.isInteger(n) || (n as number) < 0) fail('Resource amounts must be whole numbers');
    bag[r] = n as number;
  }
  return bag;
}

function pay(state: GameState, p: PlayerState, cost: Partial<ResourceBag>, what: string): void {
  if (!hasAll(p.resources, cost)) fail(`Not enough resources for ${what}`);
  for (const r of RESOURCES) {
    const n = cost[r] ?? 0;
    p.resources[r] -= n;
    state.bank[r] += n;
  }
}

function requireCurrent(state: GameState, playerId: number): void {
  if (state.currentPlayer !== playerId) fail('It is not your turn');
}

/** The player may build now: their own main phase, or their special build slot. */
function requireBuilder(state: GameState, playerId: number): void {
  if (state.phase === 'main') {
    requireCurrent(state, playerId);
    if (state.freeRoads > 0) fail('Place your free roads first');
  } else if (state.phase === 'specialBuild') {
    if (state.specialBuildQueue[0] !== playerId) fail('It is not your build phase');
  } else {
    fail('You cannot build right now');
  }
}

function requireMainTurn(state: GameState, playerId: number): void {
  if (state.phase !== 'main') fail('You can only do that after rolling');
  requireCurrent(state, playerId);
  if (state.freeRoads > 0) fail('Place your free roads first');
}

function updateLongestRoad(state: GameState): void {
  const lengths = state.players.map((p) => longestRoadLength(state, p.id));
  const max = Math.max(...lengths);
  const holder = state.longestRoad.owner;
  if (max < LONGEST_ROAD_MIN) {
    state.longestRoad = { owner: null, length: max };
  } else if (holder !== null && lengths[holder] === max) {
    state.longestRoad = { owner: holder, length: max };
  } else {
    const leaders = lengths.flatMap((len, id) => (len === max ? [id] : []));
    state.longestRoad = { owner: leaders.length === 1 ? leaders[0] : null, length: max };
  }
}

function checkWin(state: GameState): void {
  if (state.phase !== 'roll' && state.phase !== 'main' && state.phase !== 'robber' && state.phase !== 'discard') return;
  if (totalPoints(state, state.currentPlayer) >= state.config.victoryPoints) {
    state.winner = state.currentPlayer;
    state.phase = 'gameOver';
    state.trade = null;
  }
}

function hasRoadSpot(state: GameState, playerId: number): boolean {
  return state.board.edges.some((e) => canPlaceRoad(state, e.id, playerId));
}

function buildOptions(state: GameState, playerId: number): Action[] {
  const p = state.players[playerId];
  const out: Action[] = [];
  if (p.roadsLeft > 0 && hasAll(p.resources, COSTS.road)) {
    for (const e of state.board.edges) {
      if (canPlaceRoad(state, e.id, playerId)) out.push({ type: 'placeRoad', player: playerId, edge: e.id });
    }
  }
  if (p.settlementsLeft > 0 && hasAll(p.resources, COSTS.settlement)) {
    for (const v of state.board.vertices) {
      if (canPlaceSettlement(state, v.id, playerId, true)) {
        out.push({ type: 'placeSettlement', player: playerId, vertex: v.id });
      }
    }
  }
  if (p.citiesLeft > 0 && hasAll(p.resources, COSTS.city)) {
    state.buildings.forEach((b, vertex) => {
      if (b && b.owner === playerId && b.type === 'settlement') {
        out.push({ type: 'buildCity', player: playerId, vertex });
      }
    });
  }
  if (state.devDeck.length > 0 && hasAll(p.resources, COSTS.devCard)) {
    out.push({ type: 'buyDevCard', player: playerId });
  }
  return out;
}

function startTurn(state: GameState): void {
  state.currentPlayer = (state.currentPlayer + 1) % state.players.length;
  state.turnNumber += 1;
  state.phase = 'roll';
  state.dice = null;
  state.devCardPlayed = false;
  state.freeRoads = 0;
  state.trade = null;
  state.specialBuildQueue = [];
}

/** Drop players from the front of the queue who have nothing they could build. */
function trimSpecialBuildQueue(state: GameState): void {
  while (state.specialBuildQueue.length > 0 && buildOptions(state, state.specialBuildQueue[0]).length === 0) {
    state.specialBuildQueue.shift();
  }
}

function produce(state: GameState, roll: number): void {
  const owed = state.players.map(() => emptyBag());
  for (const hex of state.board.hexes) {
    const resource = TERRAIN_RESOURCE[hex.terrain];
    if (hex.number !== roll || !resource) continue;
    for (const v of hex.vertices) {
      const b = state.buildings[v];
      if (!b) continue;
      const cards = b.type === 'city' ? 2 : 1;
      if (hex.id === state.robberHex) state.stats.blocked[b.owner] += cards;
      else owed[b.owner][resource] += cards;
    }
  }
  const give = (id: number, r: Resource, cards: number) => {
    state.players[id].resources[r] += cards;
    state.stats.produced[id][r] += cards;
  };
  for (const r of RESOURCES) {
    const claimants = owed.flatMap((bag, id) => (bag[r] > 0 ? [id] : []));
    const total = claimants.reduce((sum, id) => sum + owed[id][r], 0);
    if (total === 0) continue;
    if (total <= state.bank[r]) {
      for (const id of claimants) give(id, r, owed[id][r]);
      state.bank[r] -= total;
    } else if (claimants.length === 1) {
      // A single claimant takes whatever the bank has left; a shortage shared
      // between several players means nobody receives that resource.
      give(claimants[0], r, state.bank[r]);
      state.bank[r] = 0;
    }
  }
}

function takeDevCard(state: GameState, p: PlayerState, card: DevCard): void {
  requireCurrent(state, p.id);
  if (state.devCardPlayed) fail('You have already played a development card this turn');
  const i = p.devCards.indexOf(card);
  if (i < 0) fail('You do not have that card to play');
  p.devCards.splice(i, 1);
  state.devCardPlayed = true;
}

function apply(state: GameState, a: Action): void {
  if (state.phase === 'gameOver') fail('The game is over');
  if (typeof a !== 'object' || a === null) fail('Malformed action');
  const p = getPlayer(state, a.player);
  const n = state.players.length;

  switch (a.type) {
    case 'placeSettlement': {
      if (state.phase === 'setup') {
        const setup = state.setup!;
        requireCurrent(state, p.id);
        if (setup.step !== 'settlement') fail('Place your road first');
        if (!canPlaceSettlement(state, a.vertex, p.id, false)) fail('You cannot settle there');
        state.buildings[a.vertex] = { owner: p.id, type: 'settlement' };
        p.settlementsLeft -= 1;
        if (setup.index >= n) {
          for (const h of state.board.vertices[a.vertex].hexes) {
            const resource = TERRAIN_RESOURCE[state.board.hexes[h].terrain];
            if (resource && state.bank[resource] > 0) {
              state.bank[resource] -= 1;
              p.resources[resource] += 1;
            }
          }
        }
        setup.step = 'road';
        setup.lastVertex = a.vertex;
        return;
      }
      requireBuilder(state, p.id);
      if (p.settlementsLeft <= 0) fail('You have no settlements left');
      if (!canPlaceSettlement(state, a.vertex, p.id, true)) fail('You cannot settle there');
      pay(state, p, COSTS.settlement, 'a settlement');
      state.buildings[a.vertex] = { owner: p.id, type: 'settlement' };
      p.settlementsLeft -= 1;
      updateLongestRoad(state);
      break;
    }

    case 'takeBackSettlement': {
      const setup = state.setup;
      if (state.phase !== 'setup' || !setup) fail('Settlements can only be moved while placing starting pieces');
      requireCurrent(state, p.id);
      if (setup.step !== 'road' || setup.lastVertex === null) fail('There is no settlement to move');
      state.buildings[setup.lastVertex] = null;
      p.settlementsLeft += 1;
      if (setup.index >= n) {
        // The second settlement paid out its starting cards, and those are all this player holds.
        for (const r of RESOURCES) {
          state.bank[r] += p.resources[r];
          p.resources[r] = 0;
        }
      }
      setup.step = 'settlement';
      setup.lastVertex = null;
      return;
    }

    case 'placeRoad': {
      if (state.phase === 'setup') {
        const setup = state.setup!;
        requireCurrent(state, p.id);
        if (setup.step !== 'road') fail('Place your settlement first');
        const edge = state.board.edges[a.edge];
        if (!edge || state.roads[a.edge] !== null || !edge.vertices.includes(setup.lastVertex!)) {
          fail('The road must touch the settlement you just placed');
        }
        state.roads[a.edge] = p.id;
        p.roadsLeft -= 1;
        setup.index += 1;
        if (setup.index >= 2 * n) {
          state.setup = null;
          state.phase = 'roll';
          state.currentPlayer = 0;
          state.turnNumber = 1;
        } else {
          setup.step = 'settlement';
          setup.lastVertex = null;
          state.currentPlayer = setupPlayer(setup.index, n);
        }
        return;
      }
      const free = state.phase === 'main' && state.currentPlayer === p.id && state.freeRoads > 0;
      if (!free) requireBuilder(state, p.id);
      if (p.roadsLeft <= 0) fail('You have no roads left');
      if (!canPlaceRoad(state, a.edge, p.id)) fail('You cannot build a road there');
      if (!free) pay(state, p, COSTS.road, 'a road');
      state.roads[a.edge] = p.id;
      p.roadsLeft -= 1;
      if (free) {
        state.freeRoads -= 1;
        if (p.roadsLeft === 0 || !hasRoadSpot(state, p.id)) state.freeRoads = 0;
      }
      updateLongestRoad(state);
      break;
    }

    case 'buildCity': {
      requireBuilder(state, p.id);
      const b = state.buildings[a.vertex];
      if (!b || b.owner !== p.id || b.type !== 'settlement') fail('You need a settlement there first');
      if (p.citiesLeft <= 0) fail('You have no cities left');
      pay(state, p, COSTS.city, 'a city');
      b.type = 'city';
      p.citiesLeft -= 1;
      p.settlementsLeft += 1;
      break;
    }

    case 'rollDice': {
      if (state.phase !== 'roll') fail('You cannot roll now');
      requireCurrent(state, p.id);
      let dice: [number, number];
      if (state.config.debugDice && a.dice) {
        dice = [a.dice[0], a.dice[1]];
        if (!dice.every((d) => Number.isInteger(d) && d >= 1 && d <= 6)) fail('Bad dice');
      } else if (state.config.dice === 'balanced') {
        if (state.diceDeck.length === 0) state.diceDeck = shuffle(state, Array.from({ length: 36 }, (_, i) => i));
        const combination = state.diceDeck.pop()!;
        dice = [1 + Math.floor(combination / 6), 1 + (combination % 6)];
      } else {
        dice = [1 + randInt(state, 6), 1 + randInt(state, 6)];
      }
      state.dice = dice;
      const roll = dice[0] + dice[1];
      state.stats.rolls[roll] += 1;
      if (roll === 7) {
        state.pendingDiscards = {};
        for (const other of state.players) {
          const total = bagTotal(other.resources);
          if (total > state.config.discardLimit) state.pendingDiscards[other.id] = Math.floor(total / 2);
        }
        state.robberReturnPhase = 'main';
        state.phase = Object.keys(state.pendingDiscards).length > 0 ? 'discard' : 'robber';
      } else {
        produce(state, roll);
        state.phase = 'main';
      }
      break;
    }

    case 'discard': {
      if (state.phase !== 'discard') fail('Nobody needs to discard');
      const owedCount = state.pendingDiscards[p.id];
      if (owedCount === undefined) fail('You do not need to discard');
      const bag = cleanBag(a.resources);
      if (bagTotal(bag) !== owedCount) fail(`You must discard exactly ${owedCount} cards`);
      pay(state, p, bag, 'that discard');
      state.stats.discarded[p.id] += owedCount;
      delete state.pendingDiscards[p.id];
      if (Object.keys(state.pendingDiscards).length === 0) state.phase = 'robber';
      break;
    }

    case 'moveRobber': {
      if (state.phase !== 'robber') fail('You cannot move the robber now');
      requireCurrent(state, p.id);
      if (!robberHexes(state, p.id).includes(a.hex)) fail('The robber cannot go there');
      const victims = robberVictims(state, a.hex, p.id);
      if (victims.length > 0) {
        if (a.victim === undefined || !victims.includes(a.victim)) fail('Choose a player on that hex to steal from');
        const victim = state.players[a.victim];
        const cards = RESOURCES.flatMap((r) => Array<Resource>(victim.resources[r]).fill(r));
        const stolen = cards[randInt(state, cards.length)];
        victim.resources[stolen] -= 1;
        p.resources[stolen] += 1;
        state.stats.stolen[p.id][victim.id] += 1;
      } else if (a.victim !== undefined) {
        fail('There is nobody to steal from on that hex');
      }
      state.robberHex = a.hex;
      state.phase = state.robberReturnPhase;
      break;
    }

    case 'buyDevCard': {
      requireBuilder(state, p.id);
      if (state.devDeck.length === 0) fail('There are no development cards left');
      pay(state, p, COSTS.devCard, 'a development card');
      p.newDevCards.push(state.devDeck.pop()!);
      break;
    }

    case 'playKnight': {
      if (state.phase !== 'roll' && state.phase !== 'main') fail('You cannot play a knight now');
      if (state.freeRoads > 0) fail('Place your free roads first');
      takeDevCard(state, p, 'knight');
      p.knightsPlayed += 1;
      if (p.knightsPlayed >= LARGEST_ARMY_MIN && p.knightsPlayed > state.largestArmy.size) {
        state.largestArmy = { owner: p.id, size: p.knightsPlayed };
      }
      state.robberReturnPhase = state.phase;
      state.phase = 'robber';
      break;
    }

    case 'playRoadBuilding': {
      requireMainTurn(state, p.id);
      takeDevCard(state, p, 'roadBuilding');
      state.freeRoads = hasRoadSpot(state, p.id) ? Math.min(2, p.roadsLeft) : 0;
      break;
    }

    case 'playYearOfPlenty': {
      requireMainTurn(state, p.id);
      const picks = a.resources;
      if (!Array.isArray(picks) || picks.length !== 2 || !picks.every(isResource)) fail('Choose two resources');
      const wanted = emptyBag();
      for (const r of picks) wanted[r] += 1;
      if (!hasAll(state.bank, wanted)) fail('The bank does not have those resources');
      takeDevCard(state, p, 'yearOfPlenty');
      for (const r of picks) {
        state.bank[r] -= 1;
        p.resources[r] += 1;
      }
      break;
    }

    case 'playMonopoly': {
      requireMainTurn(state, p.id);
      if (!isResource(a.resource)) fail('Choose a resource');
      takeDevCard(state, p, 'monopoly');
      for (const other of state.players) {
        if (other.id === p.id) continue;
        p.resources[a.resource] += other.resources[a.resource];
        other.resources[a.resource] = 0;
      }
      break;
    }

    case 'bankTrade': {
      requireMainTurn(state, p.id);
      if (!isResource(a.give) || !isResource(a.want) || a.give === a.want) fail('Choose two different resources');
      const ratio = bankRatio(state, p.id, a.give);
      if (p.resources[a.give] < ratio) fail(`You need ${ratio} ${a.give} for that trade`);
      if (state.bank[a.want] < 1) fail(`The bank has no ${a.want}`);
      p.resources[a.give] -= ratio;
      state.bank[a.give] += ratio;
      state.bank[a.want] -= 1;
      p.resources[a.want] += 1;
      state.stats.bankTrades[p.id] += 1;
      break;
    }

    case 'offerTrade': {
      requireMainTurn(state, p.id);
      const give = cleanBag(a.give);
      const want = cleanBag(a.want);
      // One side may be left empty, meaning "anything": see isOpenOffer.
      if (bagTotal(give) === 0 && bagTotal(want) === 0) fail('Say what you would give or what you want');
      if (RESOURCES.some((r) => give[r] > 0 && want[r] > 0)) fail('You cannot trade a resource for itself');
      if (!hasAll(p.resources, give)) fail('You do not have those resources');
      let to: number[] | null = null;
      if (a.to !== undefined) {
        if (!Array.isArray(a.to)) fail('Choose who to offer the trade to');
        const chosen = [...new Set(a.to)].filter((id) => Number.isInteger(id) && id !== p.id && state.players[id]);
        if (chosen.length === 0) fail('Choose who to offer the trade to');
        if (chosen.length < n - 1) to = chosen.sort((x, y) => x - y);
      }
      state.trade = { from: p.id, give, want, to, responses: {}, counters: {} };
      break;
    }

    case 'respondTrade': {
      const trade = state.trade;
      if (state.phase !== 'main' || !trade) fail('There is no trade to answer');
      if (p.id === trade.from) fail('You cannot answer your own trade');
      if (!tradeAddressees(state).includes(p.id)) fail('That offer was not made to you');
      if (a.accept && isOpenOffer(trade)) fail('Say what you would trade for it');
      if (a.accept && !hasAll(p.resources, trade.want)) fail('You do not have those resources');
      trade.responses[p.id] = a.accept === true;
      delete trade.counters[p.id];
      break;
    }

    case 'counterTrade': {
      const trade = state.trade;
      if (state.phase !== 'main' || !trade) fail('There is no trade to answer');
      if (p.id === trade.from) fail('You cannot answer your own trade');
      if (!tradeAddressees(state).includes(p.id)) fail('That offer was not made to you');
      // The action is written from the answering player's side; the offer stores the other side.
      const want = cleanBag(a.give);
      const give = cleanBag(a.want);
      if (bagTotal(give) === 0 || bagTotal(want) === 0) fail('A trade needs something on both sides');
      if (RESOURCES.some((r) => give[r] > 0 && want[r] > 0)) fail('You cannot trade a resource for itself');
      if (RESOURCES.every((r) => give[r] === trade.give[r] && want[r] === trade.want[r])) {
        fail('That is the same as the offer. Accept it instead.');
      }
      if (!hasAll(p.resources, want)) fail('You do not have those resources');
      trade.counters[p.id] = { give, want };
      trade.responses[p.id] = false;
      break;
    }

    case 'confirmTrade': {
      const trade = state.trade;
      requireMainTurn(state, p.id);
      if (!trade || trade.from !== p.id) fail('You have no open trade');
      const partner = getPlayer(state, a.with);
      // Confirming with someone who proposed other terms accepts their terms.
      const terms: TradeTerms | undefined = trade.counters[partner.id] ?? (trade.responses[partner.id] === true && !isOpenOffer(trade) ? trade : undefined);
      if (!terms) fail('That player has not accepted');
      if (!hasAll(p.resources, terms.give) || !hasAll(partner.resources, terms.want)) {
        fail('One side no longer has the resources');
      }
      for (const r of RESOURCES) {
        p.resources[r] += terms.want[r] - terms.give[r];
        partner.resources[r] += terms.give[r] - terms.want[r];
      }
      state.stats.playerTrades[p.id] += 1;
      state.stats.playerTrades[partner.id] += 1;
      state.trade = null;
      break;
    }

    case 'cancelTrade': {
      if (!state.trade || state.trade.from !== p.id) fail('You have no open trade');
      state.trade = null;
      break;
    }

    case 'endTurn': {
      if (state.phase === 'specialBuild') {
        if (state.specialBuildQueue[0] !== p.id) fail('It is not your build phase');
        p.devCards.push(...p.newDevCards);
        p.newDevCards = [];
        state.specialBuildQueue.shift();
        trimSpecialBuildQueue(state);
        if (state.specialBuildQueue.length === 0) startTurn(state);
        break;
      }
      requireMainTurn(state, p.id);
      p.devCards.push(...p.newDevCards);
      p.newDevCards = [];
      state.trade = null;
      if (state.config.specialBuildPhase) {
        state.specialBuildQueue = [];
        for (let i = 1; i < n; i++) state.specialBuildQueue.push((p.id + i) % n);
        trimSpecialBuildQueue(state);
      }
      if (state.specialBuildQueue.length > 0) state.phase = 'specialBuild';
      else startTurn(state);
      break;
    }

    default:
      fail('Unknown action');
  }

  checkWin(state);
}

// ---------------------------------------------------------------------------
// Enumerating moves (for bots, hints and simulated games)

/** A valid discard that sheds the player's most plentiful cards first. */
export function suggestedDiscard(state: GameState, playerId: number): ResourceBag {
  const hand = { ...state.players[playerId].resources };
  const out = emptyBag();
  for (let i = 0; i < (state.pendingDiscards[playerId] ?? 0); i++) {
    const r = RESOURCES.reduce((best, x) => (hand[x] > hand[best] ? x : best));
    hand[r] -= 1;
    out[r] += 1;
  }
  return out;
}

/**
 * Every action the player could take now, with two exceptions that have too
 * many variations to list: discards (one suggestion is returned), and trade
 * offers and counter-offers to other players (none are returned).
 */
export function legalActions(state: GameState, playerId: number): Action[] {
  const p = state.players[playerId];
  if (!p || state.phase === 'gameOver') return [];
  const player = playerId;
  const isCurrent = state.currentPlayer === playerId;
  const out: Action[] = [];

  switch (state.phase) {
    case 'setup': {
      if (!isCurrent) break;
      const setup = state.setup!;
      if (setup.step === 'settlement') {
        for (const v of state.board.vertices) {
          if (canPlaceSettlement(state, v.id, player, false)) out.push({ type: 'placeSettlement', player, vertex: v.id });
        }
      } else {
        for (const e of state.board.vertices[setup.lastVertex!].edges) {
          if (state.roads[e] === null) out.push({ type: 'placeRoad', player, edge: e });
        }
        out.push({ type: 'takeBackSettlement', player });
      }
      break;
    }

    case 'roll': {
      if (!isCurrent) break;
      out.push({ type: 'rollDice', player });
      if (!state.devCardPlayed && p.devCards.includes('knight')) out.push({ type: 'playKnight', player });
      break;
    }

    case 'discard': {
      if (state.pendingDiscards[playerId] !== undefined) {
        out.push({ type: 'discard', player, resources: suggestedDiscard(state, playerId) });
      }
      break;
    }

    case 'robber': {
      if (!isCurrent) break;
      for (const hex of robberHexes(state, player)) {
        const victims = robberVictims(state, hex, player);
        if (victims.length === 0) out.push({ type: 'moveRobber', player, hex });
        for (const victim of victims) out.push({ type: 'moveRobber', player, hex, victim });
      }
      break;
    }

    case 'specialBuild': {
      if (state.specialBuildQueue[0] !== playerId) break;
      out.push(...buildOptions(state, player), { type: 'endTurn', player });
      break;
    }

    case 'main': {
      const trade = state.trade;
      if (!isCurrent) {
        if (trade && trade.responses[playerId] === undefined && tradeAddressees(state).includes(playerId)) {
          if (!isOpenOffer(trade) && hasAll(p.resources, trade.want)) out.push({ type: 'respondTrade', player, accept: true });
          out.push({ type: 'respondTrade', player, accept: false });
        }
        break;
      }
      if (state.freeRoads > 0) {
        for (const e of state.board.edges) {
          if (canPlaceRoad(state, e.id, player)) out.push({ type: 'placeRoad', player, edge: e.id });
        }
        break;
      }
      out.push(...buildOptions(state, player));
      if (!state.devCardPlayed) {
        if (p.devCards.includes('knight')) out.push({ type: 'playKnight', player });
        if (p.devCards.includes('roadBuilding')) out.push({ type: 'playRoadBuilding', player });
        if (p.devCards.includes('monopoly')) {
          for (const resource of RESOURCES) out.push({ type: 'playMonopoly', player, resource });
        }
        if (p.devCards.includes('yearOfPlenty')) {
          RESOURCES.forEach((r1, i) => {
            for (const r2 of RESOURCES.slice(i)) {
              if (state.bank[r1] >= (r1 === r2 ? 2 : 1) && state.bank[r2] >= 1) {
                out.push({ type: 'playYearOfPlenty', player, resources: [r1, r2] });
              }
            }
          });
        }
      }
      for (const give of RESOURCES) {
        if (p.resources[give] < bankRatio(state, player, give)) continue;
        for (const want of RESOURCES) {
          if (want !== give && state.bank[want] > 0) out.push({ type: 'bankTrade', player, give, want });
        }
      }
      if (trade && trade.from === player) {
        for (const other of state.players) {
          const terms = trade.counters[other.id] ?? (trade.responses[other.id] === true ? trade : null);
          if (terms && hasAll(p.resources, terms.give) && hasAll(other.resources, terms.want)) {
            out.push({ type: 'confirmTrade', player, with: other.id });
          }
        }
        out.push({ type: 'cancelTrade', player });
      }
      out.push({ type: 'endTurn', player });
      break;
    }
  }
  return out;
}

/** Fresh random number from the game's own generator. Exposed for tests. */
export function gameRandom(state: GameState): number {
  return nextRandom(state);
}
