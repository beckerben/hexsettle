import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HubEvent } from './hub';

/**
 * Usage counts for the owner's review page. Nothing here identifies a person:
 * no names, no game codes, and no addresses. To count each visitor once a day
 * an address is turned into a salted hash, and only today's hashes are kept.
 */

export interface DayStats {
  /** Calendar day in UTC, YYYY-MM-DD. */
  date: string;
  visitors: number;
  connections: number;
  gamesStarted: number;
  gamesFinished: number;
  gamesAbandoned: number;
  humanSeats: number;
  botSeats: number;
  minutesPlayed: number;
}

export interface GameRecord {
  /** When the game ended, ISO time. */
  at: string;
  outcome: 'finished' | 'abandoned';
  players: number;
  humans: number;
  bots: number;
  hexes: number;
  turns: number;
  minutes: number;
  winner: 'human' | 'bot' | null;
  listed: boolean;
}

interface StatsFile {
  version: 1;
  salt: string;
  since: string;
  days: Record<string, DayStats>;
  today: { date: string; seen: string[] };
  recent: GameRecord[];
  totals: Omit<DayStats, 'date'>;
}

const KEEP_DAYS = 400;
const KEEP_GAMES = 100;
const SAVE_DELAY_MS = 5_000;

const emptyCounts = (): Omit<DayStats, 'date'> => ({
  visitors: 0,
  connections: 0,
  gamesStarted: 0,
  gamesFinished: 0,
  gamesAbandoned: 0,
  humanSeats: 0,
  botSeats: 0,
  minutesPlayed: 0,
});

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10);

export class Stats {
  private data: StatsFile;
  private file: string | null;
  private seenToday: Set<string>;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** `dir` is where the counts are kept between restarts; null keeps them in memory only. */
  constructor(dir: string | null, now = Date.now()) {
    this.file = dir ? path.join(dir, 'stats.json') : null;
    this.data = this.load(now);
    this.seenToday = new Set(this.data.today.seen);
  }

  private load(now: number): StatsFile {
    if (this.file && existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as StatsFile;
        if (parsed.version === 1) return parsed;
      } catch (error) {
        console.error('Could not read saved statistics; starting fresh', error);
      }
    }
    return {
      version: 1,
      salt: randomBytes(16).toString('hex'),
      since: new Date(now).toISOString(),
      days: {},
      today: { date: dayOf(now), seen: [] },
      recent: [],
      totals: emptyCounts(),
    };
  }

  private day(now: number): DayStats {
    const date = dayOf(now);
    if (this.data.today.date !== date) {
      this.data.today = { date, seen: [] };
      this.seenToday = new Set();
    }
    let day = this.data.days[date];
    if (!day) {
      day = this.data.days[date] = { date, ...emptyCounts() };
      const dates = Object.keys(this.data.days).sort();
      for (const old of dates.slice(0, Math.max(0, dates.length - KEEP_DAYS))) delete this.data.days[old];
    }
    return day;
  }

  private add(now: number, change: Partial<Omit<DayStats, 'date'>>): void {
    const day = this.day(now);
    for (const [key, amount] of Object.entries(change) as [keyof typeof change, number][]) {
      day[key] += amount;
      this.data.totals[key] += amount;
    }
    this.scheduleSave();
  }

  /** Someone opened the game. Counts a connection, and a visitor the first time today. */
  visit(address: string, now = Date.now()): void {
    this.day(now);
    const mark = createHash('sha256').update(`${this.data.salt}|${this.data.today.date}|${address}`).digest('hex').slice(0, 16);
    const isNew = !this.seenToday.has(mark);
    if (isNew) {
      this.seenToday.add(mark);
      this.data.today.seen.push(mark);
    }
    this.add(now, { connections: 1, visitors: isNew ? 1 : 0 });
  }

  record(event: HubEvent, now = Date.now()): void {
    if (event.type === 'gameStarted') {
      this.add(now, { gamesStarted: 1, humanSeats: event.humans, botSeats: event.bots });
      return;
    }
    const minutes = Math.round(event.durationMs / 6000) / 10;
    this.add(now, {
      gamesFinished: event.outcome === 'finished' ? 1 : 0,
      gamesAbandoned: event.outcome === 'abandoned' ? 1 : 0,
      minutesPlayed: minutes,
    });
    this.data.recent.unshift({
      at: new Date(now).toISOString(),
      outcome: event.outcome,
      players: event.players,
      humans: event.humans,
      bots: event.bots,
      hexes: event.hexes,
      turns: event.turns,
      minutes,
      winner: event.winner,
      listed: event.public,
    });
    this.data.recent.length = Math.min(this.data.recent.length, KEEP_GAMES);
  }

  /** Everything the review page shows. Carries no salt and no visitor hashes. */
  snapshot(now = Date.now()): { since: string; today: string; totals: Omit<DayStats, 'date'>; days: DayStats[]; recent: GameRecord[] } {
    this.day(now);
    return {
      since: this.data.since,
      today: this.data.today.date,
      totals: { ...this.data.totals },
      days: Object.values(this.data.days).sort((a, b) => (a.date < b.date ? 1 : -1)),
      recent: [...this.data.recent],
    };
  }

  private scheduleSave(): void {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  /** Write to disk now. Safe to call at shutdown. */
  flush(): void {
    if (!this.file) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      // Write beside the real file and swap it in, so a crash mid-write cannot leave half a file.
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.data));
      renameSync(temp, this.file);
    } catch (error) {
      console.error('Could not save statistics', error);
    }
  }
}

/** True for addresses on a home or office network (and this machine itself). */
export function isPrivateAddress(address: string): boolean {
  const a = address.replace(/^::ffff:/i, '').toLowerCase();
  if (a === '::1' || a === 'localhost') return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(a) || a.startsWith('fe80:')) return true;
  const parts = a.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [x, y] = parts;
  return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31);
}
