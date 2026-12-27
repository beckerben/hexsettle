import { randomBytes, randomInt } from 'node:crypto';
import {
  AUTO_ROLL_SECONDS,
  BOT_LEVELS,
  DEFAULT_ROOM_OPTIONS,
  MAP_PRESETS,
  MAP_STYLES,
  MAX_CHAT_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PIECE_LIMITS,
  RuleError,
  SETUP_SECONDS_CHOICES,
  STATE_VERSION,
  TURN_SECONDS_CHOICES,
  applyAction,
  botAction,
  createGame,
  defaultConfig,
  legalActions,
  mapRowsFor,
  newBotMemo,
  recommendedMap,
  tradeAddressees,
  upgradeSavedState,
  viewFor,
  type Action,
  type BotLevel,
  type BotMemo,
  type ClientMessage,
  type GameState,
  type LogEntry,
  type OpenGame,
  type RoomOptions,
  type RoomView,
  type ServerMessage,
} from '@hexsettle/engine';
import { describe } from './describe';
import type { RoomStore, SavedRoom, StoredChat } from './roomStore';

/** Anything that can receive messages: a WebSocket in production, a stub in tests. */
export interface Conn {
  send(message: ServerMessage): void;
}

/** A mistake by the person using the app, safe to show them. */
class UserError extends Error {}

interface Seat {
  clientId: string;
  name: string;
  conn: Conn | null;
  /** Present for computer players, which have no connection. */
  bot?: BotMemo;
  /** The bot is filling in for a person, who gets the seat back by rejoining. */
  standIn?: boolean;
  /** When this player's connection dropped while in the lobby (epoch milliseconds). */
  goneAt?: number;
  /** When this player's recent chat messages were sent, to stop one person flooding the table. */
  chatTimes?: number[];
  /** When this player last asked the table for a pause. */
  askedPauseAt?: number;
  /** When this player's connection went during a game (0 if they chose to leave). */
  awaySince?: number;
  /** Times in a row the clock has run out on this player without a move of their own. */
  strikes?: number;
  /** A one-time key that moves this seat to another browser. */
  transferKey?: string;
  /** Players (by their client id) whose trade offers this player turns down without being asked. */
  declines?: string[];
}

interface Room {
  code: string;
  hostId: string;
  seats: Seat[];
  watchers: Set<Conn>;
  options: RoomOptions;
  state: GameState | null;
  log: LogEntry[];
  chat: StoredChat[];
  nextLogId: number;
  lastActive: number;
  botTimer: ReturnType<typeof setTimeout> | null;
  /** Identifies the step being timed; a new step restarts the clock. */
  stageKey: string | null;
  /** When the current step runs out of time (epoch milliseconds). */
  deadline: number | null;
  /** When the step being timed began. */
  stageStartedAt: number;
  /** The step's clock was cut short because whoever must act was away when it began. */
  shortened: boolean;
  /** Counts every change sent out, so a device can tell whether it has missed one. */
  rev: number;
  turnTimer: ReturnType<typeof setTimeout> | null;
  paused: boolean;
  /** Time that was left on the clock when the host paused. */
  pausedLeftMs: number | null;
  /** When the host paused. */
  pausedAt: number;
  /** The clock is standing still for an open trade offer: what was left on it, and since when. */
  hold: { leftMs: number; since: number } | null;
  /** How long offers have held the clock in the turn with this number. */
  heldInTurn: { turn: number; ms: number };
  /** A pause someone has asked for and nobody has agreed to yet. */
  pauseRequest: { id: number; clientId: string; timer: ReturnType<typeof setTimeout> } | null;
  /** When the host of a game in progress went away. After a while the role passes to someone present. */
  hostGoneAt?: number;
  startedAt: number;
  /** Loaded from disk after a restart, and still waiting to see who comes back. */
  restored: boolean;
}

/** Things the server may want to count. They carry no names or addresses. */
export type HubEvent =
  | { type: 'gameStarted'; players: number; humans: number; bots: number; hexes: number; public: boolean }
  | {
      type: 'gameEnded';
      outcome: 'finished' | 'abandoned';
      players: number;
      humans: number;
      bots: number;
      hexes: number;
      turns: number;
      durationMs: number;
      winner: 'human' | 'bot' | null;
      public: boolean;
    };

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOG_LIMIT = 80;
const CHAT_LIMIT = 80;
/** At most this many chat messages from one player in any ten seconds. */
const CHAT_BURST = 6;
const CHAT_WINDOW_MS = 10_000;
const IDLE_ROOM_MS = 12 * 60 * 60 * 1000;
/** However many moves reset the clock, one turn never lasts longer than this many time limits. */
const TURN_CAP_FACTOR = 5;
/** What a completed trade, with a player or the bank, adds to the clock. */
const TRADE_BONUS_MS = 5_000;
/** A player who has left gets only this long, so the table is not kept waiting. */
const AWAY_LIMIT_MS = 8_000;
/** Someone connected who lets the clock run out this many times in a row is treated as away until they move. */
const IDLE_STRIKES = 2;
/** A request to pause stands this long, and one player may ask this often. */
const PAUSE_REQUEST_MS = 30_000;
const PAUSE_REQUEST_EVERY_MS = 60_000;
const BOT_NAMES = ['Ada', 'Bram', 'Cleo', 'Dax', 'Edda', 'Finn', 'Gwen', 'Hugo', 'Ivy', 'Jude'];

export interface HubOptions {
  /** Pause before a bot's move, so people can follow what happened. */
  botDelayMs?: number;
  /** Shorter pause for answers that do not change the board (discards, trade replies). */
  botQuickDelayMs?: number;
  /** How often a waiting bot looks again. */
  botRecheckMs?: number;
  /** Most games held at once. When full, the longest-abandoned game makes room for a new one. */
  maxRooms?: number;
  /** Where rooms are kept between restarts. Without one, a restart ends every game. */
  store?: RoomStore;
  /**
   * How long a lobby keeps the seat of someone whose connection dropped, so a page refresh
   * or a phone waking up gets it back. 0 gives the seat up at once.
   */
  lobbyGraceMs?: number;
  /**
   * During a game, how long a host whose connection dropped keeps the role before it passes to
   * a player who is present. A host who chooses to leave passes it on at once.
   */
  hostGraceMs?: number;
  /** After a restart, how long a lobby keeps the seats of people who have not come back yet. */
  restoreGraceMs?: number;
  /**
   * During a game, how long a player's connection must have been gone before the others may let
   * a bot play for them, so a phone that blinks out for a few seconds is left alone.
   */
  takeoverWaitMs?: number;
  /** Identifies the client files being served. Browsers still running older ones are told to reload. */
  build?: string;
  /** Told about games starting and ending, for usage statistics. */
  onEvent?: (event: HubEvent) => void;
  /** Random whole number from 0 up to (not including) n. Tests pass a repeatable one. */
  randomInt?: (n: number) => number;
}

function cleanName(input: unknown): string {
  const name = String(input ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
  if (!name) throw new UserError('Enter a name first');
  return name;
}

function cleanClientId(input: unknown): string {
  if (typeof input !== 'string' || input.length < 8 || input.length > 64) throw new UserError('Bad session');
  return input;
}

function cleanCode(input: unknown): string {
  return String(input ?? '').trim().toUpperCase();
}

/** A seat that belongs to a person, including one a bot is minding for them. */
const isPerson = (seat: Seat): boolean => !seat.bot || seat.standIn === true;

function mergeOptions(current: RoomOptions, patch: Partial<RoomOptions>): RoomOptions {
  const next = { ...current };
  if (typeof patch !== 'object' || patch === null) return next;
  const int = (n: unknown, min: number, max: number) => Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
  if (patch.map !== undefined && (patch.map === 'auto' || Object.hasOwn(MAP_PRESETS, patch.map))) next.map = patch.map;
  if (MAP_STYLES.includes(patch.mapStyle!)) next.mapStyle = patch.mapStyle!;
  if (int(patch.victoryPoints, 5, 20)) next.victoryPoints = patch.victoryPoints!;
  if (patch.numberPlacement === 'random' || patch.numberPlacement === 'balanced') next.numberPlacement = patch.numberPlacement;
  if (typeof patch.friendlyRobber === 'boolean') next.friendlyRobber = patch.friendlyRobber;
  if (patch.specialBuildPhase === 'auto' || typeof patch.specialBuildPhase === 'boolean') {
    next.specialBuildPhase = patch.specialBuildPhase;
  }
  if (int(patch.discardLimit, 5, 15)) next.discardLimit = patch.discardLimit!;
  if (TURN_SECONDS_CHOICES.includes(patch.turnSeconds as number)) next.turnSeconds = patch.turnSeconds!;
  if (SETUP_SECONDS_CHOICES.includes(patch.setupSeconds as number)) next.setupSeconds = patch.setupSeconds!;
  if (patch.dice === 'random' || patch.dice === 'balanced') next.dice = patch.dice;
  if (typeof patch.public === 'boolean') next.public = patch.public;
  if (typeof patch.hideBank === 'boolean') next.hideBank = patch.hideBank;
  if (int(patch.maxPlayers, MIN_PLAYERS, MAX_PLAYERS)) next.maxPlayers = patch.maxPlayers!;
  for (const piece of ['roads', 'settlements', 'cities'] as const) {
    if (int(patch[piece], PIECE_LIMITS[piece][0], PIECE_LIMITS[piece][1])) next[piece] = patch[piece]!;
  }
  return next;
}

export class Hub {
  private rooms = new Map<string, Room>();
  private where = new Map<Conn, Room>();
  private botDelayMs: number;
  private botQuickDelayMs: number;
  private botRecheckMs: number;
  private rand: (n: number) => number;
  private maxRooms: number;
  private onEvent: (event: HubEvent) => void;
  private store: RoomStore | null;
  private lobbyGraceMs: number;
  private hostGraceMs: number;
  private takeoverWaitMs: number;
  private build: string | undefined;

  constructor(options: HubOptions = {}) {
    this.botDelayMs = options.botDelayMs ?? 900;
    this.botQuickDelayMs = options.botQuickDelayMs ?? 350;
    this.botRecheckMs = options.botRecheckMs ?? 1500;
    this.rand = options.randomInt ?? ((n) => randomInt(n));
    this.maxRooms = options.maxRooms ?? 200;
    this.onEvent = options.onEvent ?? (() => {});
    this.lobbyGraceMs = options.lobbyGraceMs ?? 0;
    this.hostGraceMs = options.hostGraceMs ?? 0;
    this.takeoverWaitMs = options.takeoverWaitMs ?? 0;
    this.build = options.build;
    this.store = options.store ?? null;
    if (this.store) {
      for (const saved of this.store.load()) this.restore(saved);
      if (this.rooms.size > 0) {
        const timer = setTimeout(() => this.pruneRestored(), options.restoreGraceMs ?? 90_000);
        timer.unref?.();
      }
    }
  }

  // --- Saving and restoring ----------------------------------------------------

  /** Bring a room back from disk. Nobody is connected yet; players rejoin with their own keys. */
  private restore(saved: SavedRoom): void {
    try {
      if (!/^[A-Z]{4}$/.test(saved.code) || this.rooms.has(saved.code)) throw new Error('bad or duplicate code');
      if (!Array.isArray(saved.seats) || !saved.seats.some((s) => !s.bot || s.standIn)) throw new Error('no players');
      if (!Number.isInteger(saved.version) || saved.version < 1 || saved.version > STATE_VERSION) {
        throw new Error(`saved with version ${saved.version}`);
      }
      if (saved.state) {
        if (!upgradeSavedState(saved.state, saved.version)) throw new Error(`saved with version ${saved.version}`);
        // Prove the saved game still works with the current rules before trusting it.
        viewFor(saved.state, null);
        for (const p of saved.state.players) legalActions(saved.state, p.id);
        if (saved.state.players.length !== saved.seats.length) throw new Error('seats do not match the game');
      }
      this.rooms.set(saved.code, {
        code: saved.code,
        hostId: saved.hostId,
        seats: saved.seats.map((s) => ({
          clientId: s.clientId,
          name: s.name,
          conn: null,
          awaySince: Date.now(),
          ...(s.bot ? { bot: s.bot } : {}),
          ...(s.bot && s.standIn ? { standIn: true } : {}),
          ...(Array.isArray(s.declines) && s.declines.length > 0 ? { declines: s.declines.filter((id) => typeof id === 'string') } : {}),
        })),
        watchers: new Set(),
        options: { ...DEFAULT_ROOM_OPTIONS, ...saved.options },
        state: saved.state,
        log: saved.log ?? [],
        chat: Array.isArray(saved.chat) ? saved.chat : [],
        nextLogId: saved.nextLogId ?? 1,
        lastActive: saved.lastActive ?? Date.now(),
        botTimer: null,
        stageKey: null,
        deadline: null,
        stageStartedAt: 0,
        shortened: false,
        rev: 0,
        turnTimer: null,
        paused: false,
        pausedLeftMs: null,
        pausedAt: 0,
        hold: null,
        heldInTurn: { turn: 0, ms: 0 },
        pauseRequest: null,
        hostGoneAt: Date.now(),
        startedAt: saved.startedAt ?? Date.now(),
        restored: true,
      });
    } catch (error) {
      console.error(`Discarding saved game ${saved?.code}:`, error instanceof Error ? error.message : error);
      if (saved?.code) this.store?.remove(saved.code);
    }
  }

  /**
   * A lobby normally drops a seat the moment its player disconnects. After a restart everyone
   * is disconnected at once, so restored lobbies wait a little for people to return first.
   */
  private pruneRestored(): void {
    for (const room of [...this.rooms.values()]) {
      if (!room.restored) continue;
      room.restored = false;
      if (room.state) continue;
      room.seats = room.seats.filter((s) => s.conn || s.bot);
      const humans = room.seats.filter((s) => !s.bot);
      if (humans.length === 0) {
        this.close(room);
        continue;
      }
      if (!humans.some((s) => s.clientId === room.hostId)) room.hostId = humans[0].clientId;
      this.broadcast(room);
    }
  }

  private persist(room: Room): void {
    if (!this.store || this.rooms.get(room.code) !== room) return;
    this.store.save({
      version: STATE_VERSION,
      code: room.code,
      hostId: room.hostId,
      seats: room.seats.map((s) => ({
        clientId: s.clientId,
        name: s.name,
        ...(s.bot ? { bot: { ...s.bot } } : {}),
        ...(s.bot && s.standIn ? { standIn: true } : {}),
        ...(s.declines?.length ? { declines: s.declines.slice() } : {}),
      })),
      options: room.options,
      state: room.state,
      log: room.log.slice(),
      chat: room.chat.slice(),
      nextLogId: room.nextLogId,
      lastActive: room.lastActive,
      startedAt: room.startedAt,
    });
  }

  /** Write every room out now. Called just before the server stops. */
  saveAll(): void {
    if (!this.store) return;
    for (const room of this.rooms.values()) this.persist(room);
    this.store.flush();
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  /** Handle one message from a client. Never throws. */
  handle(conn: Conn, message: unknown): void {
    try {
      if (typeof message !== 'object' || message === null || typeof (message as { t?: unknown }).t !== 'string') {
        throw new UserError('Malformed message');
      }
      this.dispatch(conn, message as ClientMessage);
    } catch (error) {
      if (error instanceof UserError || error instanceof RuleError) {
        conn.send({ t: 'error', message: error.message });
      } else {
        console.error('Unexpected error handling message', error);
        conn.send({ t: 'error', message: 'Something went wrong with that move' });
      }
    }
  }

  /** The connection closed. */
  disconnect(conn: Conn): void {
    this.detach(conn, true);
  }

  /** Remove rooms nobody has touched for a long time. */
  sweep(now = Date.now()): void {
    for (const room of this.rooms.values()) {
      const anyoneHere = room.watchers.size > 0 || room.seats.some((s) => s.conn);
      if (!anyoneHere && now - room.lastActive > IDLE_ROOM_MS) this.close(room);
    }
  }

  private dispatch(conn: Conn, msg: ClientMessage): void {
    switch (msg.t) {
      case 'create': {
        const name = cleanName(msg.name);
        const clientId = cleanClientId(msg.clientId);
        this.detach(conn);
        this.makeRoomFor();
        const room: Room = {
          code: this.newCode(),
          hostId: clientId,
          seats: [{ clientId, name, conn }],
          watchers: new Set(),
          options: { ...DEFAULT_ROOM_OPTIONS },
          state: null,
          log: [],
          chat: [],
          nextLogId: 1,
          lastActive: Date.now(),
          botTimer: null,
          stageKey: null,
          deadline: null,
          stageStartedAt: 0,
          shortened: false,
          rev: 0,
          turnTimer: null,
          paused: false,
          pausedLeftMs: null,
          pausedAt: 0,
          hold: null,
          heldInTurn: { turn: 0, ms: 0 },
          pauseRequest: null,
          startedAt: 0,
          restored: false,
        };
        this.rooms.set(room.code, room);
        this.where.set(conn, room);
        this.broadcast(room);
        return;
      }

      case 'join': {
        const room = this.findRoom(msg.code);
        const clientId = cleanClientId(msg.clientId);
        const existing = room.seats.find((s) => s.clientId === clientId);
        if (existing?.bot && !existing.standIn) throw new UserError('Bad session');
        if (existing) {
          // Same browser coming back: take the seat over from any old connection.
          delete existing.goneAt;
          delete existing.awaySince;
          if (existing.clientId === room.hostId) delete room.hostGoneAt;
          if (existing.bot) {
            // A bot was minding the seat; its owner plays on from here.
            delete existing.bot;
            delete existing.standIn;
            room.stageKey = null;
            this.addLog(room, `${existing.name} is back and playing again`, room.seats.indexOf(existing));
          }
          if (existing.conn && existing.conn !== conn) {
            this.where.delete(existing.conn);
            existing.conn.send({ t: 'left' });
          }
          if (this.where.get(conn) !== room) this.detach(conn);
          existing.conn = conn;
          if (!room.state) existing.name = cleanName(msg.name);
          this.restoreClock(room, room.seats.indexOf(existing));
        } else {
          if (room.state) throw new UserError('That game has already started. You can watch it instead.');
          if (room.seats.length >= room.options.maxPlayers) throw new UserError('That game is full');
          const name = cleanName(msg.name);
          this.detach(conn);
          room.seats.push({ clientId, name, conn });
        }
        room.watchers.delete(conn);
        this.where.set(conn, room);
        this.broadcast(room);
        return;
      }

      case 'watch': {
        const room = this.findRoom(msg.code);
        this.detach(conn);
        room.watchers.add(conn);
        this.where.set(conn, room);
        this.updateClock(room);
        conn.send({ t: 'room', room: this.view(room, null) });
        this.scheduleBots(room);
        return;
      }

      case 'leave': {
        this.detach(conn);
        conn.send({ t: 'left' });
        return;
      }

      case 'list': {
        conn.send({ t: 'games', games: this.openGames() });
        return;
      }

      case 'ping': {
        // Proof for the device that the connection is alive, and a second chance at anything it missed.
        const room = this.where.get(conn);
        conn.send({ t: 'pong', inRoom: room !== undefined, ...(this.build ? { build: this.build } : {}) });
        if (room && msg.rev !== room.rev) {
          const seat = room.seats.findIndex((s) => s.conn === conn);
          conn.send({ t: 'room', room: this.view(room, seat < 0 ? null : seat) });
        }
        return;
      }

      case 'claim': {
        // The seat's owner made a key in one browser and opened it in this one.
        const room = this.findRoom(msg.code);
        const clientId = cleanClientId(msg.clientId);
        const key = typeof msg.key === 'string' ? msg.key : '';
        const target = key.length >= 16 ? room.seats.find((s) => s.transferKey === key && isPerson(s)) : undefined;
        if (!target) throw new UserError('That link has already been used or is no longer valid');
        if (room.seats.some((s) => s !== target && s.clientId === clientId)) {
          throw new UserError('This browser already has another seat in that game');
        }
        delete target.transferKey;
        const old = target.clientId;
        if (room.hostId === old) room.hostId = clientId;
        if (room.pauseRequest?.clientId === old) room.pauseRequest.clientId = clientId;
        for (const entry of room.chat) if (entry.clientId === old) entry.clientId = clientId;
        target.clientId = clientId;
        this.dispatch(conn, { t: 'join', code: room.code, name: target.name, clientId });
        return;
      }

      case 'quickPlay': {
        // Join the fullest open game there is; with none waiting, open a new public one.
        const clientId = cleanClientId(msg.clientId);
        const name = cleanName(msg.name);
        const waiting = this.openGames().sort((a, b) => b.players - a.players)[0];
        if (waiting) {
          this.dispatch(conn, { t: 'join', code: waiting.code, name, clientId });
        } else {
          this.dispatch(conn, { t: 'create', name, clientId });
          const made = this.where.get(conn)!;
          made.options = { ...made.options, public: true };
          this.broadcast(made);
        }
        return;
      }
    }

    const room = this.where.get(conn);
    if (!room) throw new UserError('You are not in a game');
    const seat = room.seats.findIndex((s) => s.conn === conn);
    const isHost = seat >= 0 && room.seats[seat].clientId === room.hostId;
    room.lastActive = Date.now();

    switch (msg.t) {
      case 'options': {
        if (!isHost) throw new UserError('Only the host can change the options');
        if (room.state) throw new UserError('The game has already started');
        room.options = mergeOptions(room.options, msg.options);
        // The limit cannot be set below the number already seated.
        room.options.maxPlayers = Math.max(room.options.maxPlayers, room.seats.length);
        break;
      }

      case 'addBot': {
        if (!isHost) throw new UserError('Only the host can add bots');
        if (room.state) throw new UserError('The game has already started');
        if (room.seats.length >= room.options.maxPlayers) throw new UserError('That game is full');
        const taken = new Set(room.seats.map((s) => s.name));
        const name = BOT_NAMES.find((n) => !taken.has(n)) ?? `Bot ${room.seats.length + 1}`;
        const level: BotLevel = BOT_LEVELS.includes(msg.level as BotLevel) ? msg.level! : 'normal';
        room.seats.push({
          clientId: `bot-${room.nextLogId++}-${randomInt(1e9)}-${randomInt(1e9)}`,
          name,
          conn: null,
          bot: newBotMemo(level, 1 + this.rand(2 ** 31 - 2)),
        });
        break;
      }

      case 'setBotLevel': {
        if (!isHost) throw new UserError('Only the host can change bots');
        if (room.state) throw new UserError('The game has already started');
        const target = room.seats[msg.seat];
        if (!target?.bot) throw new UserError('That seat is not a bot');
        if (!BOT_LEVELS.includes(msg.level)) throw new UserError('Unknown bot level');
        target.bot = newBotMemo(msg.level, target.bot.rng);
        break;
      }

      case 'pause': {
        if (!isHost) throw new UserError(msg.paused ? 'Only the host can pause the game. You can ask for a pause.' : 'Only the host can resume the game');
        if (!room.state || room.state.phase === 'gameOver') throw new UserError('There is no game to pause');
        if (msg.paused === true && !room.paused) {
          this.pause(room);
          this.addLog(room, `${room.seats[seat].name} paused the game`, seat);
        } else if (msg.paused === false && room.paused) {
          this.resume(room);
          this.addLog(room, `${room.seats[seat].name} resumed the game`, seat);
        }
        break;
      }

      case 'pauseRequest': {
        if (seat < 0) throw new UserError('Only players can ask for a pause');
        if (!room.state || room.state.phase === 'gameOver') throw new UserError('There is no game to pause');
        if (room.paused) throw new UserError('The game is already paused');
        if (isHost) throw new UserError('You are the host: you can pause the game yourself');
        if (room.pauseRequest) throw new UserError('Someone has already asked for a pause');
        const asker = room.seats[seat];
        if (!room.seats.some((s) => s !== asker && s.conn)) throw new UserError('Nobody else is here to agree to a pause');
        const now = Date.now();
        if (asker.askedPauseAt !== undefined && now - asker.askedPauseAt < PAUSE_REQUEST_EVERY_MS) {
          throw new UserError('You asked for a pause a moment ago. Give it a minute.');
        }
        asker.askedPauseAt = now;
        const id = room.nextLogId;
        const timer = setTimeout(() => {
          if (room.pauseRequest?.id !== id || this.rooms.get(room.code) !== room) return;
          room.pauseRequest = null;
          this.guarded(room, 'update', () => this.broadcast(room));
        }, PAUSE_REQUEST_MS);
        timer.unref?.();
        room.pauseRequest = { id, clientId: asker.clientId, timer };
        this.addLog(room, `${asker.name} asks to pause the game`, seat);
        break;
      }

      case 'pauseAgree': {
        if (seat < 0) throw new UserError('Only players can agree to a pause');
        const request = room.pauseRequest;
        if (!request || !room.state || room.state.phase === 'gameOver' || room.paused) throw new UserError('Nobody is asking for a pause');
        if (request.clientId === room.seats[seat].clientId) throw new UserError('Someone else has to agree to your pause');
        const asker = room.seats.find((s) => s.clientId === request.clientId);
        this.pause(room);
        this.addLog(room, `${room.seats[seat].name} agreed to ${asker?.name ?? 'a player'}'s pause. The host can resume.`, seat);
        break;
      }

      case 'removeBot': {
        if (!isHost) throw new UserError('Only the host can remove bots');
        if (room.state) throw new UserError('The game has already started');
        const target = room.seats[msg.seat];
        if (!target?.bot) throw new UserError('That seat is not a bot');
        room.seats = room.seats.filter((s) => s !== target);
        break;
      }

      case 'kick': {
        if (!isHost) throw new UserError('Only the host can remove players');
        if (room.state) throw new UserError('The game has already started');
        const target = room.seats[msg.seat];
        if (!target || target.bot || msg.seat === seat) throw new UserError('That player cannot be removed');
        room.seats = room.seats.filter((s) => s !== target);
        this.dismiss(target, 'The host removed you from the game');
        break;
      }

      case 'botTakeover': {
        const state = room.state;
        if (seat < 0) throw new UserError('You are watching this game');
        if (!state || state.phase === 'gameOver') throw new UserError('There is no game in progress');
        const target = room.seats[msg.seat];
        if (!target || target.bot || msg.seat === seat) throw new UserError('That seat cannot be handed to a bot');
        const forGood = msg.forGood === true;
        if (forGood && !isHost) throw new UserError('Only the host can remove a player');
        if (!forGood && target.conn) throw new UserError('That player is still here');
        if (!forGood && !this.mayTakeOver(target)) throw new UserError('Give them a moment to reconnect first');
        target.bot = newBotMemo('normal', 1 + this.rand(2 ** 31 - 2));
        if (forGood) {
          this.dismiss(target, 'The host removed you from the game');
          // A new key, so the old one can no longer claim the seat.
          target.clientId = `bot-${room.nextLogId}-${randomInt(1e9)}-${randomInt(1e9)}`;
          this.addLog(room, `${target.name} was removed from the game. A bot plays on in that seat.`, msg.seat);
        } else {
          target.standIn = true;
          this.addLog(room, `A bot is playing for ${target.name} until they come back`, msg.seat);
        }
        room.stageKey = null;
        break;
      }

      case 'start': {
        if (!isHost) throw new UserError('Only the host can start the game');
        if (room.state) throw new UserError('The game has already started');
        if (room.seats.length < MIN_PLAYERS) throw new UserError(`You need at least ${MIN_PLAYERS} players`);
        this.start(room);
        break;
      }

      case 'action': {
        if (seat < 0) throw new UserError('You are watching this game');
        if (!room.state) throw new UserError('The game has not started');
        if (room.paused) throw new UserError('The game is paused');
        if (typeof msg.action !== 'object' || msg.action === null) throw new UserError('Malformed move');
        // The seat comes from the connection, never from what the client claims.
        const action = { ...msg.action, player: seat };
        if ('dice' in action) delete action.dice;
        this.play(room, action);
        // A move of their own shows the player is here.
        delete room.seats[seat].strikes;
        this.restoreClock(room, seat);
        this.extendClock(room, seat, action.type);
        break;
      }

      case 'seatKey': {
        if (seat < 0) throw new UserError('You are watching this game');
        const mine = room.seats[seat];
        mine.transferKey ??= randomBytes(16).toString('hex');
        conn.send({ t: 'seatKey', key: mine.transferKey });
        return;
      }

      case 'chat': {
        if (seat < 0) throw new UserError('Only players can chat');
        // Control characters out, runs of white space down to one.
        const text = String(msg.text ?? '')
          .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_CHAT_LENGTH);
        if (!text) return;
        const sender = room.seats[seat];
        const now = Date.now();
        sender.chatTimes = (sender.chatTimes ?? []).filter((t) => now - t < CHAT_WINDOW_MS);
        if (sender.chatTimes.length >= CHAT_BURST) throw new UserError('You are sending messages too quickly');
        sender.chatTimes.push(now);
        room.chat.push({ id: room.nextLogId++, clientId: sender.clientId, name: sender.name, text });
        if (room.chat.length > CHAT_LIMIT) room.chat.splice(0, room.chat.length - CHAT_LIMIT);
        break;
      }

      case 'autoDecline': {
        if (seat < 0) throw new UserError('You are watching this game');
        const other = room.seats[msg.seat];
        if (!Number.isInteger(msg.seat) || !other || msg.seat === seat) throw new UserError('Choose another player');
        const mine = room.seats[seat];
        const rest = (mine.declines ?? []).filter((id) => id !== other.clientId);
        if (msg.on === true) rest.push(other.clientId);
        if (rest.length > 0) mine.declines = rest;
        else delete mine.declines;
        // An offer of theirs already on the table is answered now.
        if (room.state && !room.paused) this.autoDecline(room);
        break;
      }

      case 'backToLobby': {
        if (!isHost) throw new UserError('Only the host can do that');
        if (room.state && room.state.phase !== 'gameOver') throw new UserError('The game is still going');
        room.state = null;
        room.paused = false;
        room.pausedLeftMs = null;
        room.log = [];
        room.seats = room.seats.filter((s) => s.conn || s.bot);
        for (const s of room.seats) if (s.bot) s.bot = newBotMemo(s.bot.level, s.bot.rng);
        break;
      }

      default:
        throw new UserError('Unknown message');
    }
    this.broadcast(room);
  }

  /** Apply a move for whichever seat the action names, and log it. Throws RuleError if illegal. */
  private play(room: Room, action: Action): void {
    const before = room.state!;
    const after = applyAction(before, action);
    room.state = after;
    const name = (s: number) => room.seats[s]?.name ?? `Player ${s + 1}`;
    for (const text of describe(before, after, action, name)) this.addLog(room, text, action.player);
    if (after.winner !== null && before.winner === null) this.reportEnd(room, 'finished');
    if (action.type === 'offerTrade') this.autoDecline(room);
  }

  /** Say no to the open offer for everyone who has chosen to turn down its maker's offers. */
  private autoDecline(room: Room): void {
    const trade = room.state?.trade;
    if (!trade) return;
    const from = room.seats[trade.from]?.clientId;
    if (from === undefined) return;
    for (const id of tradeAddressees(room.state!)) {
      if (trade.responses[id] !== undefined || !room.seats[id]?.declines?.includes(from)) continue;
      try {
        this.play(room, { type: 'respondTrade', player: id, accept: false });
      } catch (error) {
        if (!(error instanceof RuleError)) throw error;
      }
    }
  }

  /** Disconnect a person from their seat and tell them why. */
  private dismiss(target: Seat, reason: string): void {
    const conn = target.conn;
    target.conn = null;
    if (!conn) return;
    this.where.delete(conn);
    conn.send({ t: 'left' });
    conn.send({ t: 'error', message: reason });
  }

  private reportEnd(room: Room, outcome: 'finished' | 'abandoned'): void {
    const state = room.state;
    if (!state) return;
    const bots = room.seats.filter((s) => s.bot).length;
    this.onEvent({
      type: 'gameEnded',
      outcome,
      players: room.seats.length,
      humans: room.seats.length - bots,
      bots,
      hexes: state.board.hexes.length,
      turns: state.turnNumber,
      durationMs: Date.now() - room.startedAt,
      winner: state.winner === null ? null : room.seats[state.winner]?.bot ? 'bot' : 'human',
      public: room.options.public,
    });
  }

  /** Games in the lobby that their host has listed and that still have a free seat. */
  private openGames(): OpenGame[] {
    const games: OpenGame[] = [];
    for (const room of this.rooms.values()) {
      if (room.state || !room.options.public || room.seats.length >= room.options.maxPlayers) continue;
      const host = room.seats.find((s) => s.clientId === room.hostId);
      if (!host?.conn) continue;
      games.push({
        code: room.code,
        host: host.name,
        players: room.seats.length,
        maxPlayers: room.options.maxPlayers,
        options: room.options,
      });
    }
    return games;
  }

  /** What is going on right now, for the usage page. */
  summary(): { lobbies: number; playing: number; finished: number; peopleConnected: number; watchers: number } {
    const out = { lobbies: 0, playing: 0, finished: 0, peopleConnected: 0, watchers: 0 };
    for (const room of this.rooms.values()) {
      if (!room.state) out.lobbies += 1;
      else if (room.state.phase === 'gameOver') out.finished += 1;
      else out.playing += 1;
      out.peopleConnected += room.seats.filter((s) => s.conn).length;
      out.watchers += room.watchers.size;
    }
    return out;
  }

  private pause(room: Room): void {
    this.dropPauseRequest(room);
    this.endHold(room);
    room.paused = true;
    room.pausedAt = Date.now();
    room.pausedLeftMs = room.deadline === null ? null : Math.max(0, room.deadline - Date.now());
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = null;
    room.deadline = null;
  }

  private dropPauseRequest(room: Room): void {
    if (room.pauseRequest) clearTimeout(room.pauseRequest.timer);
    room.pauseRequest = null;
  }

  /**
   * In a game, somebody present should hold the host's powers (pausing, resuming, going back to
   * the lobby). When the host has been away long enough, the next player along who is here takes over.
   */
  private passHostIfDue(room: Room): void {
    if (!room.state || room.hostGoneAt === undefined) return;
    const at = room.seats.findIndex((s) => s.clientId === room.hostId);
    if (at >= 0 && room.seats[at].conn) {
      delete room.hostGoneAt;
      return;
    }
    if (Date.now() - room.hostGoneAt < this.hostGraceMs) return;
    const n = room.seats.length;
    const order = Array.from({ length: n }, (_, i) => room.seats[(Math.max(at, 0) + 1 + i) % n]);
    const next = order.find((s) => s.conn && !s.bot);
    if (!next) return;
    room.hostId = next.clientId;
    delete room.hostGoneAt;
    this.addLog(room, `${next.name} is now the host`, room.seats.indexOf(next));
  }

  private resume(room: Room): void {
    room.paused = false;
    // Time spent paused does not count toward the longest a turn may last.
    room.stageStartedAt += Date.now() - room.pausedAt;
    const left = room.pausedLeftMs;
    room.pausedLeftMs = null;
    if (left !== null && room.state && Hub.stageOf(room.state) === room.stageKey) {
      // Give people a moment to find their place again.
      this.setDeadline(room, Date.now() + Math.max(left, 5_000));
    } else {
      room.stageKey = null;
    }
  }

  /** If a bot has something to do, arrange for it to move after a short pause. */
  private scheduleBots(room: Room): void {
    if (room.botTimer || room.paused || !room.state || room.state.phase === 'gameOver') return;
    const state = room.state;
    const ready = room.seats.some((s, i) => s.bot && legalActions(state, i).length > 0);
    if (!ready) return;
    // Bots stop while nobody is here to see them play.
    if (!room.seats.some((s) => s.conn) && room.watchers.size === 0) return;
    const quick = state.phase === 'discard' || state.trade !== null;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      this.guarded(room, 'bot move', () => this.botStep(room));
    }, quick ? this.botQuickDelayMs : this.botDelayMs);
    room.botTimer.unref?.();
  }

  private botStep(room: Room): void {
    const state = room.state;
    if (!state || room.paused || state.phase === 'gameOver' || this.rooms.get(room.code) !== room) return;
    let waiting = false;
    for (let seat = 0; seat < room.seats.length; seat++) {
      const memo = room.seats[seat].bot;
      if (!memo) continue;
      const legal = legalActions(state, seat);
      if (legal.length === 0) continue;
      let action: Action | null = null;
      try {
        action = botAction(state, seat, memo, Date.now());
        if (!action) {
          waiting = true;
          continue;
        }
        this.play(room, action);
      } catch (error) {
        // A bot must never stall the table: fall back to its last listed option (ending the turn, usually).
        console.error(`Bot in seat ${seat} failed to move`, action, error);
        this.play(room, Hub.safest(legal));
      }
      this.broadcast(room);
      return;
    }
    // A bot is waiting on someone (answers to its offer, say): look again shortly.
    if (!waiting || room.botTimer) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      this.guarded(room, 'bot move', () => this.botStep(room));
    }, this.botRecheckMs);
    room.botTimer.unref?.();
  }

  /** Keep the number of games bounded: drop the longest-abandoned one, or refuse if all are in use. */
  private makeRoomFor(): void {
    if (this.rooms.size < this.maxRooms) return;
    let oldest: Room | null = null;
    for (const room of this.rooms.values()) {
      const anyoneHere = room.watchers.size > 0 || room.seats.some((s) => s.conn);
      if (!anyoneHere && (!oldest || room.lastActive < oldest.lastActive)) oldest = room;
    }
    if (!oldest) throw new UserError('The server is full right now. Please try again later.');
    this.close(oldest);
  }

  // --- Turn clock -------------------------------------------------------------

  private static stageOf(state: GameState): string {
    return [
      state.turnNumber,
      state.phase,
      state.currentPlayer,
      // One clock covers a starting settlement and its road, so moving the settlement cannot win more time.
      state.setup?.index ?? '',
      state.specialBuildQueue[0] ?? '',
    ].join('|');
  }

  /** Seats that the clock is waiting on. */
  private static waitingOn(state: GameState): number[] {
    if (state.phase === 'discard') return Object.keys(state.pendingDiscards).map(Number);
    if (state.phase === 'specialBuild') return state.specialBuildQueue.slice(0, 1);
    return [state.currentPlayer];
  }

  /** The move to fall back on when a choice fails: the last listed, which ends or passes the turn. */
  private static safest(legal: Action[]): Action {
    const moves = legal.filter((a) => a.type !== 'takeBackSettlement');
    return moves[moves.length - 1] ?? legal[legal.length - 1];
  }

  /** Milliseconds allowed for the step the game is on. 0 means untimed. */
  private static limitFor(room: Room, state: GameState): number {
    if (state.phase === 'roll') return AUTO_ROLL_SECONDS * 1000;
    return (state.phase === 'setup' ? room.options.setupSeconds : room.options.turnSeconds) * 1000;
  }

  private anyoneHere(room: Room): boolean {
    return room.watchers.size > 0 || room.seats.some((s) => s.conn);
  }

  /** Start a fresh clock whenever the game has moved on to a new step. */
  private updateClock(room: Room): void {
    const state = room.state;
    const limit = state ? Hub.limitFor(room, state) : 0;
    if (!state || state.phase === 'gameOver' || limit === 0 || !this.anyoneHere(room)) {
      this.stopClock(room);
      return;
    }
    if (room.paused) return;
    const key = Hub.stageOf(state);
    if (key === room.stageKey) {
      this.holdForTrade(room, state);
      return;
    }
    this.endHold(room);
    room.stageKey = key;
    room.stageStartedAt = Date.now();
    // Away: no connection, or connected but letting every clock run out.
    const away = Hub.waitingOn(state).every((seat) => {
      const s = room.seats[seat];
      return !s?.bot && (!s?.conn || (s.strikes ?? 0) >= IDLE_STRIKES);
    });
    room.shortened = away && limit > AWAY_LIMIT_MS;
    this.setDeadline(room, Date.now() + (away ? Math.min(limit, AWAY_LIMIT_MS) : limit));
    this.holdForTrade(room, state);
  }

  /**
   * A player whose connection dropped for a moment is back while the short "away" clock is
   * still running on their own step: give them what is left of the normal time instead.
   */
  private restoreClock(room: Room, seat: number): void {
    const state = room.state;
    if (!state || !room.shortened || room.paused || room.deadline === null) return;
    if (Hub.stageOf(state) !== room.stageKey || !Hub.waitingOn(state).includes(seat)) return;
    room.shortened = false;
    const full = room.stageStartedAt + Hub.limitFor(room, state);
    if (full > room.deadline) this.setDeadline(room, full);
  }

  private setDeadline(room: Room, at: number): void {
    room.deadline = at;
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      this.guarded(room, 'time-out', () => this.timeUp(room));
    }, Math.max(0, at - Date.now()));
    room.turnTimer.unref?.();
  }

  private stopClock(room: Room): void {
    this.endHold(room);
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = null;
    room.stageKey = null;
    room.deadline = null;
  }

  /** The latest the step being timed may end, however many moves are made in it. */
  private static latestEnd(room: Room): number {
    return room.stageStartedAt + TURN_CAP_FACTOR * room.options.turnSeconds * 1000;
  }

  /**
   * Stop the clock while a trade offer is open, so waiting for answers costs its maker nothing,
   * and start it again where it stopped once the offer is gone. Offers can hold the clock for
   * one time limit per turn in all; after that it runs even with an offer open.
   */
  private holdForTrade(room: Room, state: GameState): void {
    const open = state.phase === 'main' && state.trade !== null;
    if (!open) {
      this.endHold(room);
      return;
    }
    if (room.hold || room.deadline === null) return;
    if (room.heldInTurn.turn !== state.turnNumber) room.heldInTurn = { turn: state.turnNumber, ms: 0 };
    const now = Date.now();
    const allowed = Math.min(room.options.turnSeconds * 1000 - room.heldInTurn.ms, Hub.latestEnd(room) - now);
    if (allowed <= 0) return;
    room.hold = { leftMs: Math.max(0, room.deadline - now), since: now };
    room.deadline = null;
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      this.guarded(room, 'trade wait', () => {
        this.endHold(room);
        this.broadcast(room);
      });
    }, allowed);
    room.turnTimer.unref?.();
  }

  /** Start a held clock again with the time that was left on it. */
  private endHold(room: Room): void {
    const hold = room.hold;
    if (!hold) return;
    const now = Date.now();
    room.hold = null;
    room.heldInTurn.ms += now - hold.since;
    this.setDeadline(room, Math.min(now + hold.leftMs, Hub.latestEnd(room)));
  }

  /**
   * Building or playing a card on your own turn puts the clock back to the full limit, so the
   * limit is time to think about the next thing, not a budget for the whole turn. A completed
   * trade only adds a little, and making or cancelling an offer adds nothing, so trading cannot
   * be used to stall. One turn can still never run longer than TURN_CAP_FACTOR limits.
   */
  private extendClock(room: Room, seat: number, move: Action['type']): void {
    const state = room.state;
    if (!state || (room.deadline === null && !room.hold)) return;
    if (move === 'offerTrade' || move === 'cancelTrade') return;
    const mine =
      (state.phase === 'main' && state.currentPlayer === seat) ||
      (state.phase === 'specialBuild' && state.specialBuildQueue[0] === seat);
    if (!mine || Hub.stageOf(state) !== room.stageKey) return;
    const now = Date.now();
    const limit = room.options.turnSeconds * 1000;
    const left = room.hold ? room.hold.leftMs : room.deadline! - now;
    const traded = move === 'confirmTrade' || move === 'bankTrade';
    const fresh = Math.min(traded ? left + TRADE_BONUS_MS : limit, limit, Hub.latestEnd(room) - now);
    if (fresh <= left) return;
    if (room.hold) room.hold.leftMs = fresh;
    else this.setDeadline(room, now + fresh);
  }

  /**
   * Time ran out: do the least that keeps the game moving. Forced choices
   * (starting spots, discards, the robber, free roads) are made the way a bot
   * would; a turn that is simply unfinished is rolled or ended.
   */
  private timeUp(room: Room): void {
    if (!room.state || room.paused || room.state.phase === 'gameOver' || this.rooms.get(room.code) !== room) return;
    room.stageKey = null;
    room.deadline = null;
    if (!this.anyoneHere(room)) return;

    const told = new Set<number>();
    const auto = (seat: number, choose: (state: GameState) => Action | null): void => {
      const state = room.state!;
      const fallback = legalActions(state, seat);
      let action: Action | null = null;
      try {
        action = choose(state);
      } catch (error) {
        console.error('Could not choose an automatic move', error);
      }
      action ??= Hub.safest(fallback);
      if (!action) return;
      if (!told.has(seat)) {
        told.add(seat);
        const who = room.seats[seat];
        const name = who?.name ?? `Player ${seat + 1}`;
        this.addLog(room, `${name} ran out of time`, seat);
        if (who?.conn && !who.bot) {
          who.strikes = (who.strikes ?? 0) + 1;
          if (who.strikes === IDLE_STRIKES) {
            this.addLog(room, `${name} does not seem to be playing: their turns are short until they make a move`, seat);
          }
        }
      }
      try {
        this.play(room, action);
      } catch (error) {
        console.error('Automatic move failed', action, error);
        try {
          this.play(room, Hub.safest(fallback));
        } catch {
          // nothing more to try; the next time-out has another go
        }
      }
    };
    const asBot = (seat: number) => (state: GameState) => botAction(state, seat, newBotMemo());

    const state = room.state;
    const current = state.currentPlayer;
    switch (state.phase) {
      case 'setup': {
        // Finish this player's placement: the settlement if it is not down yet, then its road.
        const index = state.setup!.index;
        for (let i = 0; i < 2 && room.state!.setup?.index === index; i++) auto(current, asBot(current));
        break;
      }
      case 'robber':
        auto(current, asBot(current));
        break;
      case 'roll':
        // Expected on any turn, so it is not logged as running out of time or held against the player.
        this.play(room, { type: 'rollDice', player: current });
        break;
      case 'discard':
        for (const seat of Object.keys(state.pendingDiscards).map(Number)) auto(seat, asBot(seat));
        break;
      case 'main':
        for (let i = 0; i < 2 && room.state!.phase === 'main' && room.state!.freeRoads > 0; i++) auto(current, asBot(current));
        if (room.state!.phase === 'main' && room.state!.currentPlayer === current) {
          auto(current, () => ({ type: 'endTurn', player: current }));
        }
        break;
      case 'specialBuild': {
        const builder = state.specialBuildQueue[0];
        auto(builder, () => ({ type: 'endTurn', player: builder }));
        break;
      }
    }
    this.broadcast(room);
  }

  /**
   * Run something a timer started. A mistake in there must cost one move in one game, never
   * the server: an error thrown from a timer would otherwise stop the whole process.
   */
  private guarded(room: Room, what: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      console.error(`Unexpected error during a ${what} in game ${room.code}`, error);
      try {
        // Carry on from whatever state the game is in.
        if (this.rooms.get(room.code) === room) this.broadcast(room);
      } catch (again) {
        console.error(`Game ${room.code} could not be carried on`, again);
      }
    }
  }

  /** Others may let a bot play for this person: they are gone, and have been for long enough. */
  private mayTakeOver(seat: Seat): boolean {
    if (seat.conn || seat.bot) return false;
    return seat.awaySince === undefined || Date.now() - seat.awaySince >= this.takeoverWaitMs;
  }

  private close(room: Room): void {
    if (room.state && room.state.phase !== 'gameOver') this.reportEnd(room, 'abandoned');
    this.stopClock(room);
    if (room.botTimer) clearTimeout(room.botTimer);
    room.botTimer = null;
    this.rooms.delete(room.code);
    this.store?.remove(room.code);
  }

  private start(room: Room): void {
    const n = room.seats.length;
    // Shuffle seats so turn order is not just the order people joined in.
    for (let i = n - 1; i > 0; i--) {
      const j = this.rand(i + 1);
      [room.seats[i], room.seats[j]] = [room.seats[j], room.seats[i]];
    }
    const base = defaultConfig(n);
    const o = room.options;
    let config;
    try {
      config = defaultConfig(n, {
        seed: 1 + this.rand(2 ** 31 - 2),
        mapRows: mapRowsFor(o.map === 'auto' ? recommendedMap(n) : o.map, o.mapStyle),
        mapStyle: o.mapStyle,
        victoryPoints: o.victoryPoints,
        numberPlacement: o.numberPlacement,
        friendlyRobber: o.friendlyRobber,
        discardLimit: o.discardLimit,
        dice: o.dice,
        pieces: { roads: o.roads, settlements: o.settlements, cities: o.cities },
        specialBuildPhase: o.specialBuildPhase === 'auto' ? base.specialBuildPhase : o.specialBuildPhase,
      });
    } catch (error) {
      throw new UserError(error instanceof Error ? error.message : 'Those options do not work together');
    }
    room.state = createGame(config);
    room.paused = false;
    room.pausedLeftMs = null;
    room.startedAt = Date.now();
    const botCount = room.seats.filter((s) => s.bot).length;
    this.onEvent({
      type: 'gameStarted',
      players: n,
      humans: n - botCount,
      bots: botCount,
      hexes: room.state.board.hexes.length,
      public: o.public,
    });
    room.log = [];
    this.addLog(room, `The game begins. ${room.seats[0].name} places first.`, null);
  }

  private addLog(room: Room, text: string, player: number | null): void {
    room.log.push({ id: room.nextLogId++, text, player });
    if (room.log.length > LOG_LIMIT) room.log.splice(0, room.log.length - LOG_LIMIT);
  }

  private findRoom(codeInput: unknown): Room {
    const room = this.rooms.get(cleanCode(codeInput));
    if (!room) throw new UserError('There is no game with that code');
    return room;
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_LETTERS[this.rand(CODE_LETTERS.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  /** Seats in a lobby whose owners dropped and did not come back in time are given up. */
  private pruneLobby(room: Room): void {
    if (this.rooms.get(room.code) !== room || room.state) return;
    const now = Date.now();
    const expired = (s: Seat) => !s.conn && !s.bot && s.goneAt !== undefined && now - s.goneAt >= this.lobbyGraceMs - 50;
    if (!room.seats.some(expired)) return;
    room.seats = room.seats.filter((s) => !expired(s));
    const humans = room.seats.filter((s) => !s.bot);
    if (humans.length === 0) {
      for (const watcher of room.watchers) {
        this.where.delete(watcher);
        watcher.send({ t: 'left' });
      }
      this.close(room);
      return;
    }
    if (!humans.some((s) => s.clientId === room.hostId)) room.hostId = (humans.find((s) => s.conn) ?? humans[0]).clientId;
    this.broadcast(room);
  }

  /**
   * Take a connection out of whatever room it is in. `dropped` means the connection was lost
   * rather than the person choosing to go, which in a lobby earns a short wait for them to return.
   */
  private detach(conn: Conn, dropped = false): void {
    const room = this.where.get(conn);
    if (!room) return;
    this.where.delete(conn);
    room.watchers.delete(conn);
    const seat = room.seats.find((s) => s.conn === conn);
    if (seat) {
      seat.conn = null;
      delete seat.strikes;
      if (room.pauseRequest?.clientId === seat.clientId) this.dropPauseRequest(room);
      if (room.state) {
        seat.awaySince = dropped ? Date.now() : 0;
        if (dropped && this.takeoverWaitMs > 0) {
          // Let the table know once the wait is over, so the "let a bot play" button appears.
          const timer = setTimeout(() => {
            if (this.rooms.get(room.code) === room && !seat.conn && !seat.bot) this.guarded(room, 'update', () => this.broadcast(room));
          }, this.takeoverWaitMs + 20);
          timer.unref?.();
        }
      }
      if (room.state && seat.clientId === room.hostId) {
        // Only the host can pause and resume, so a host who goes must not strand everyone else:
        // at once when they chose to leave, after a wait when the connection dropped.
        room.hostGoneAt = dropped ? Date.now() : 0;
        if (dropped && this.hostGraceMs > 0) {
          const timer = setTimeout(() => {
            if (this.rooms.get(room.code) === room && room.hostGoneAt !== undefined) this.guarded(room, 'update', () => this.broadcast(room));
          }, this.hostGraceMs + 20);
          timer.unref?.();
        }
      }
      if (!room.state && !room.restored && dropped && this.lobbyGraceMs > 0) {
        seat.goneAt = Date.now();
        const timer = setTimeout(() => this.guarded(room, 'lobby tidy-up', () => this.pruneLobby(room)), this.lobbyGraceMs);
        timer.unref?.();
      } else if (!room.state && !room.restored) {
        // Before the game starts a seat is not worth holding once its owner has chosen to leave.
        room.seats = room.seats.filter((s) => s !== seat);
        const nextHost = room.seats.find((s) => !s.bot);
        if (room.hostId === seat.clientId && nextHost) room.hostId = nextHost.clientId;
      }
    }
    // A room with only bots left in it has nobody to play for.
    if (!room.seats.some(isPerson)) {
      for (const watcher of room.watchers) {
        this.where.delete(watcher);
        watcher.send({ t: 'left' });
      }
      this.close(room);
      return;
    }
    this.broadcast(room);
  }

  private view(room: Room, seat: number | null): RoomView {
    const state = room.state;
    return {
      code: room.code,
      rev: room.rev,
      status: !state ? 'lobby' : state.phase === 'gameOver' ? 'finished' : 'playing',
      host: Math.max(0, room.seats.findIndex((s) => s.clientId === room.hostId)),
      you: seat,
      members: room.seats.map((s, i) => ({
        seat: i,
        name: s.name,
        connected: s.conn !== null || s.bot !== undefined,
        bot: s.bot !== undefined,
        ...(s.bot ? { level: s.bot.level } : {}),
        ...(s.bot && s.standIn ? { standIn: true } : {}),
        ...(state && state.phase !== 'gameOver' && this.mayTakeOver(s) ? { takeover: true } : {}),
      })),
      options: room.options,
      game: state ? viewFor(state, seat, { hideBank: room.options.hideBank }) : null,
      legal: state && seat !== null ? legalActions(state, seat) : [],
      log: room.log,
      chat: room.chat.map((entry) => {
        const at = room.seats.findIndex((s) => s.clientId === entry.clientId);
        return { id: entry.id, seat: at < 0 ? null : at, name: entry.name, text: entry.text };
      }),
      timeLeftMs: room.paused
        ? room.pausedLeftMs
        : room.hold
          ? room.hold.leftMs
          : room.deadline === null
            ? null
            : Math.max(0, room.deadline - Date.now()),
      clockHeld: room.hold !== null,
      paused: room.paused,
      pauseRequest:
        room.pauseRequest && state && state.phase !== 'gameOver' && !room.paused
          ? { id: room.pauseRequest.id, seat: room.seats.findIndex((s) => s.clientId === room.pauseRequest!.clientId) }
          : null,
      autoDecline:
        seat === null
          ? []
          : (room.seats[seat]?.declines ?? []).map((id) => room.seats.findIndex((s) => s.clientId === id)).filter((i) => i >= 0),
    };
  }

  private broadcast(room: Room): void {
    this.passHostIfDue(room);
    this.persist(room);
    this.updateClock(room);
    room.rev += 1;
    room.seats.forEach((seat, i) => seat.conn?.send({ t: 'room', room: this.view(room, i) }));
    if (room.watchers.size > 0) {
      const view = this.view(room, null);
      for (const watcher of room.watchers) watcher.send({ t: 'room', room: view });
    }
    this.scheduleBots(room);
  }
}
