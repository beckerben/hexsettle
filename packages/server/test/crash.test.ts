import { describe, expect, it, vi } from 'vitest';
import type { RoomView, ServerMessage } from '@hexsettle/engine';

// Every bot decision blows up, as a bug in the bot would.
vi.mock('@hexsettle/engine', async (original) => ({
  ...(await original<typeof import('@hexsettle/engine')>()),
  botAction: () => {
    throw new Error('bot bug');
  },
}));

const { Hub } = await import('../src/hub');

describe('a bug in a bot or an automatic move', () => {
  it('does not stop the server or the game', () => {
    vi.useFakeTimers();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const hub = new Hub({ botDelayMs: 10, botQuickDelayMs: 10, botRecheckMs: 10 });
      const messages: ServerMessage[] = [];
      const conn = { send: (m: ServerMessage) => void messages.push(m) };
      const room = (): RoomView => {
        const last = [...messages].reverse().find((m) => m.t === 'room');
        if (last?.t !== 'room') throw new Error('no room');
        return last.room;
      };
      hub.handle(conn, { t: 'create', name: 'Host', clientId: 'client-000' });
      hub.handle(conn, { t: 'addBot' });
      hub.handle(conn, { t: 'options', options: { setupSeconds: 30, turnSeconds: 15 } });
      hub.handle(conn, { t: 'start' });
      // Nobody touches anything: bots and the clock must carry the game along regardless.
      expect(() => vi.advanceTimersByTime(10 * 60_000)).not.toThrow();
      expect(room().game!.phase).not.toBe('setup');
      expect(room().game!.turnNumber).toBeGreaterThan(3);
    } finally {
      quiet.mockRestore();
      vi.useRealTimers();
    }
  });
});
