import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderReview } from '../src/review';
import { Stats, isPrivateAddress } from '../src/stats';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 27, 12);

describe('usage statistics', () => {
  it('counts a visitor once a day and every connection', () => {
    const stats = new Stats(null, T0);
    stats.visit('203.0.113.5', T0);
    stats.visit('203.0.113.5', T0 + 1000);
    stats.visit('203.0.113.6', T0 + 2000);
    stats.visit('203.0.113.5', T0 + DAY);
    const snap = stats.snapshot(T0 + DAY);
    expect(snap.totals).toMatchObject({ visitors: 3, connections: 4 });
    expect(snap.days.map((d) => [d.date, d.visitors])).toEqual([
      ['2026-11-28', 1],
      ['2026-11-27', 2],
    ]);
  });

  it('records games and survives a restart without storing addresses', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hexsettle-stats-'));
    const stats = new Stats(dir, T0);
    stats.visit('203.0.113.5', T0);
    stats.record({ type: 'gameStarted', players: 4, humans: 1, bots: 3, hexes: 19, public: false }, T0);
    stats.record(
      { type: 'gameEnded', outcome: 'finished', players: 4, humans: 1, bots: 3, hexes: 19, turns: 70, durationMs: 25 * 60_000, winner: 'bot', public: false },
      T0 + 25 * 60_000,
    );
    stats.flush();
    const saved = readFileSync(path.join(dir, 'stats.json'), 'utf8');
    expect(saved).not.toContain('203.0.113.5');

    const again = new Stats(dir, T0 + 60 * 60_000);
    again.visit('203.0.113.5', T0 + 60 * 60_000);
    const snap = again.snapshot(T0 + 60 * 60_000);
    expect(snap.totals).toMatchObject({ visitors: 1, connections: 2, gamesStarted: 1, gamesFinished: 1, humanSeats: 1, botSeats: 3, minutesPlayed: 25 });
    expect(snap.recent[0]).toMatchObject({ outcome: 'finished', turns: 70, minutes: 25, winner: 'bot' });
    expect(JSON.stringify(snap)).not.toMatch(/salt|seen/);

    const html = renderReview(snap, { lobbies: 1, playing: 2, finished: 0, peopleConnected: 5, watchers: 1, openConnections: 7 });
    expect(html).toContain('HexSettle usage');
    expect(html).toContain('A bot');
  });

  it('tells private addresses from public ones', () => {
    for (const a of ['192.168.0.20', '10.1.2.3', '172.20.0.4', '127.0.0.1', '::1', '::ffff:192.168.1.9', 'fd12:3456::1']) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ['203.0.113.5', '172.32.0.1', '8.8.8.8', '2606:4700::1', 'unknown', '']) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
  });
});
