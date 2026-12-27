import type { BotLevel } from './bot';
import type { MapStyle } from './board';
import { MAX_PLAYERS, type MapPreset } from './config';
import type { Action } from './rules';
import type { GameView } from './view';

/** The options a host can change in the lobby. */
export interface RoomOptions {
  /** "auto" picks a map to suit the number of players. */
  map: 'auto' | MapPreset;
  /** The shape of the map and how its terrain is dealt. */
  mapStyle: MapStyle;
  victoryPoints: number;
  numberPlacement: 'random' | 'balanced';
  friendlyRobber: boolean;
  /** The between-turns build phase. Off unless the host turns it on; "auto" means on for 5 or more players. */
  specialBuildPhase: 'auto' | boolean;
  discardLimit: number;
  /** "balanced" deals every two-dice combination once per 36 rolls. */
  dice: 'random' | 'balanced';
  /** Listed on the home page for anyone to join. */
  public: boolean;
  /** Seconds each step of a turn may take before the server moves on. 0 means no limit. */
  turnSeconds: number;
  /** Seconds to place each starting settlement and its road. 0 means no limit. */
  setupSeconds: number;
  /** Keep the number of cards left in the bank and the development deck secret during the game. On unless the host checks "Show". */
  hideBank: boolean;
  /** The most seats this game may fill, people and bots together. */
  maxPlayers: number;
  /** Pieces each player has to build with over the whole game. */
  roads: number;
  settlements: number;
  cities: number;
}

/** The smallest and largest number of each piece a host may give every player. */
export const PIECE_LIMITS = {
  roads: [5, 30],
  settlements: [2, 10],
  cities: [0, 10],
} as const;

/** The dice roll by themselves this long after a turn begins, whatever the time limit. */
export const AUTO_ROLL_SECONDS = 5;

export const TURN_SECONDS_CHOICES = [0, 15, 30, 45, 60, 90, 120, 180];
export const SETUP_SECONDS_CHOICES = [0, 30, 60, 90, 120, 180, 300];

export const DEFAULT_ROOM_OPTIONS: RoomOptions = {
  map: 'auto',
  mapStyle: 'classic',
  victoryPoints: 10,
  numberPlacement: 'balanced',
  friendlyRobber: false,
  specialBuildPhase: false,
  discardLimit: 7,
  turnSeconds: 30,
  setupSeconds: 60,
  dice: 'random',
  public: false,
  hideBank: true,
  maxPlayers: MAX_PLAYERS,
  roads: 15,
  settlements: 5,
  cities: 4,
};

export interface Member {
  seat: number;
  name: string;
  connected: boolean;
  /** A computer player run by the server. */
  bot: boolean;
  /** How well a bot plays. Only present for bots. */
  level?: BotLevel;
  /** A bot playing for a person who may come back and take the seat again. */
  standIn?: boolean;
  /** This person has been away long enough that the others may let a bot play for them. */
  takeover?: boolean;
}

/** A game waiting for players, as shown in the public list. */
export interface OpenGame {
  code: string;
  host: string;
  players: number;
  maxPlayers: number;
  options: RoomOptions;
}

export interface LogEntry {
  id: number;
  text: string;
  /** Seat the entry is about, for coloring. */
  player: number | null;
}

/** A line of chat. Chat is not filtered or reviewed by anyone. */
export interface ChatEntry {
  id: number;
  /** Seat of the player who wrote it, or null if they are no longer in the game. */
  seat: number | null;
  name: string;
  text: string;
}

export const MAX_CHAT_LENGTH = 240;

export interface RoomView {
  code: string;
  /** Counts up every time the room changes, so a device can tell whether it has the latest. */
  rev: number;
  status: 'lobby' | 'playing' | 'finished';
  /** Seat of the host. */
  host: number;
  /** Your seat, or null when watching. */
  you: number | null;
  members: Member[];
  options: RoomOptions;
  game: GameView | null;
  /** Moves you could make right now. */
  legal: Action[];
  log: LogEntry[];
  chat: ChatEntry[];
  /** Milliseconds left for whoever must act, measured when this was sent. Null when untimed. */
  timeLeftMs: number | null;
  /** The clock is standing still while a trade offer is open. The game itself goes on. */
  clockHeld: boolean;
  /** The clock is stopped; nobody can move until the host resumes. */
  paused: boolean;
  /** A player has asked for a pause, which takes effect once any other player agrees. */
  pauseRequest: { id: number; seat: number } | null;
  /** Seats whose trade offers are turned down for you without asking. Empty when watching. */
  autoDecline: number[];
}

export type ClientMessage =
  | { t: 'create'; name: string; clientId: string }
  | { t: 'join'; code: string; name: string; clientId: string }
  | { t: 'watch'; code: string }
  | { t: 'options'; options: Partial<RoomOptions> }
  | { t: 'addBot'; level?: BotLevel }
  | { t: 'setBotLevel'; seat: number; level: BotLevel }
  | { t: 'pause'; paused: boolean }
  /** Ask the table for a pause. Anyone seated may; it happens once one other person agrees. */
  | { t: 'pauseRequest' }
  | { t: 'pauseAgree' }
  | { t: 'list' }
  /**
   * Sent every few seconds to prove the connection still works. `rev` is the newest room this
   * device has seen; if the server has moved on, it sends the room again.
   */
  | { t: 'ping'; rev?: number }
  /** Ask for a one-time key that moves your seat to another browser or device. */
  | { t: 'seatKey' }
  /** Take over the seat a key was made for. The browser that had it loses it. */
  | { t: 'claim'; code: string; key: string; clientId: string }
  | { t: 'quickPlay'; name: string; clientId: string }
  | { t: 'removeBot'; seat: number }
  /** In the lobby: take a person out of the game. Host only. */
  | { t: 'kick'; seat: number }
  /**
   * During a game: let a bot play a person's seat. Anyone may do this for a player who is away,
   * and that player gets the seat back on returning. With `forGood` (host only) they do not.
   */
  | { t: 'botTakeover'; seat: number; forGood?: boolean }
  | { t: 'start' }
  | { t: 'action'; action: Action }
  | { t: 'chat'; text: string }
  /** Turn down every trade offer from the player in this seat without asking, or stop doing so. */
  | { t: 'autoDecline'; seat: number; on: boolean }
  | { t: 'backToLobby' }
  | { t: 'leave' };

export type ServerMessage =
  | { t: 'room'; room: RoomView }
  | { t: 'games'; games: OpenGame[] }
  | { t: 'error'; message: string }
  /** Answer to a ping. `inRoom` is false when this connection is not seated in or watching any game. */
  | { t: 'pong'; inRoom: boolean; build?: string }
  | { t: 'seatKey'; key: string }
  | { t: 'left' };

export const MAX_NAME_LENGTH = 16;
