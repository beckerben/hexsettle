import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BotMemo, GameState, LogEntry, RoomOptions } from '@hexsettle/engine';

/**
 * A chat line as the server keeps it. The writer is recorded by their private key rather than
 * their seat, because seats are shuffled when the game starts; the key is never sent to browsers.
 */
export interface StoredChat {
  id: number;
  clientId: string;
  name: string;
  text: string;
}

/** A room as written to disk. Connections and timers are not saved; they are rebuilt. */
export interface SavedRoom {
  /** STATE_VERSION when it was written. An older game is upgraded on loading if the engine knows how, else discarded. */
  version: number;
  code: string;
  hostId: string;
  seats: { clientId: string; name: string; bot?: BotMemo; standIn?: boolean; declines?: string[] }[];
  options: RoomOptions;
  state: GameState | null;
  log: LogEntry[];
  chat?: StoredChat[];
  nextLogId: number;
  lastActive: number;
  startedAt: number;
}

/** Where rooms are kept between restarts. */
export interface RoomStore {
  load(): SavedRoom[];
  /** Called on every change to a room; implementations may batch writes. */
  save(room: SavedRoom): void;
  remove(code: string): void;
  /** Write anything still waiting. Called at shutdown. */
  flush(): void;
}

const WRITE_DELAY_MS = 1_500;
const SAFE_CODE = /^[A-Z]{4}$/;

/**
 * One JSON file per room under `<dir>/rooms`. Writes are held back for a
 * moment so a burst of moves costs one write, and are swapped into place so a
 * crash mid-write cannot leave half a file.
 *
 * The files hold each seat's private rejoin key, so the directory must stay
 * on the server (it is a Docker volume, never served or committed).
 */
export class FileRoomStore implements RoomStore {
  private dir: string;
  private waiting = new Map<string, SavedRoom>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'rooms');
    mkdirSync(this.dir, { recursive: true });
  }

  load(): SavedRoom[] {
    const rooms: SavedRoom[] = [];
    for (const name of readdirSync(this.dir)) {
      const file = path.join(this.dir, name);
      if (!name.endsWith('.json')) {
        // A leftover from an interrupted write.
        if (name.endsWith('.tmp')) rmSync(file, { force: true });
        continue;
      }
      try {
        rooms.push(JSON.parse(readFileSync(file, 'utf8')) as SavedRoom);
      } catch (error) {
        console.error(`Could not read saved game ${name}; removing it`, error);
        rmSync(file, { force: true });
      }
    }
    return rooms;
  }

  save(room: SavedRoom): void {
    if (!SAFE_CODE.test(room.code)) return;
    this.waiting.set(room.code, room);
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), WRITE_DELAY_MS);
    this.timer.unref?.();
  }

  remove(code: string): void {
    if (!SAFE_CODE.test(code)) return;
    this.waiting.delete(code);
    rmSync(path.join(this.dir, `${code}.json`), { force: true });
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const [code, room] of this.waiting) {
      const file = path.join(this.dir, `${code}.json`);
      try {
        writeFileSync(`${file}.tmp`, JSON.stringify(room));
        renameSync(`${file}.tmp`, file);
      } catch (error) {
        console.error(`Could not save game ${code}`, error);
      }
    }
    this.waiting.clear();
  }

  /** For tests and diagnostics. */
  has(code: string): boolean {
    return existsSync(path.join(this.dir, `${code}.json`));
  }
}
