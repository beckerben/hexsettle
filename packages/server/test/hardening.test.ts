import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESOURCES, type Action, type GameState, type RoomView, type ServerMessage } from '@hexsettle/engine';
import { Hub, type Conn } from '../src/hub';

class FakeConn implements Conn {
  messages: ServerMessage[] = [];
  send(message: ServerMessage) {
    this.messages.push(message);
  }
  get room(): RoomView {
    const last = [...this.messages].reverse().find((m) => m.t === 'room');
    if (!last || last.t !== 'room') throw new Error('no room received');
    return last.room;
  }
  get lastError(): string | null {
    const last = this.messages[this.messages.length - 1];
    return last?.t === 'error' ? last.message : null;
  }
}

function seededInt(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff;
    return x % n;
  };
}

/** A started game. `bySeat[i]` is the connection playing seat i. Starting pieces are already placed. */
function started(hub: Hub, count: number, options: Record<string, unknown> = {}) {
  const conns = Array.from({ length: count }, () => new FakeConn());
  hub.handle(conns[0], { t: 'create', name: 'Host', clientId: 'client-000' });
  const code = conns[0].room.code;
  for (let i = 1; i < count; i++) hub.handle(conns[i], { t: 'join', code, name: `P${i}`, clientId: `client-00${i}` });
  hub.handle(conns[0], { t: 'options', options: { setupSeconds: 0, turnSeconds: 0, ...options } });
  hub.handle(conns[0], { t: 'start' });
  const bySeat = conns.slice().sort((a, b) => a.room.you! - b.room.you!);
  while (conns[0].room.game!.phase === 'setup') {
    const conn = bySeat[conns[0].room.game!.currentPlayer];
    hub.handle(conn, { t: 'action', action: conn.room.legal[0] });
  }
  return { conns, bySeat, code };
}

/** Play this seat's whole turn in the plainest way: roll, deal with a 7, end. */
function playTurn(hub: Hub, bySeat: FakeConn[], seat: number) {
  const conn = bySeat[seat];
  for (let i = 0; i < 20 && conn.room.game!.currentPlayer === seat; i++) {
    const game = conn.room.game!;
    if (game.phase === 'discard') {
      for (const other of bySeat) {
        const discard = other.room.legal.find((a) => a.type === 'discard');
        if (discard) hub.handle(other, { t: 'action', action: discard });
      }
      continue;
    }
    const pick = (type: string) => conn.room.legal.find((a) => a.type === type);
    const action = pick('rollDice') ?? pick('moveRobber') ?? pick('endTurn');
    if (!action) throw new Error(`nothing to do in ${game.phase}`);
    hub.handle(conn, { t: 'action', action });
  }
}

describe('handing an absent player to a bot', () => {
  it('waits a little after a connection drops, but not after a player chooses to leave', () => {
    vi.useFakeTimers();
    try {
      const hub = new Hub({ randomInt: seededInt(5), takeoverWaitMs: 20_000 });
      const { bySeat } = started(hub, 3);
      hub.disconnect(bySeat[2]);
      expect(bySeat[0].room.members[2]).toMatchObject({ connected: false });
      expect(bySeat[0].room.members[2].takeover).toBeFalsy();
      hub.handle(bySeat[0], { t: 'botTakeover', seat: 2 });
      expect(bySeat[0].lastError).toMatch(/moment/i);

      vi.advanceTimersByTime(20_100);
      expect(bySeat[0].room.members[2].takeover).toBe(true);
      hub.handle(bySeat[0], { t: 'botTakeover', seat: 2 });
      expect(bySeat[0].room.members[2]).toMatchObject({ bot: true, standIn: true });

      hub.handle(bySeat[1], { t: 'leave' });
      expect(bySeat[0].room.members[1].takeover).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('rolling the dice by itself', () => {
  afterEach(() => vi.useRealTimers());

  it('rolls after five seconds, without calling it running out of time', () => {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(11) });
    const { bySeat } = started(hub, 2, { turnSeconds: 30 });
    const seat = bySeat[0].room.game!.currentPlayer;
    expect(bySeat[0].room.game!.phase).toBe('roll');
    expect(bySeat[0].room.timeLeftMs).toBe(5_000);
    vi.advanceTimersByTime(4_900);
    expect(bySeat[0].room.game!.dice).toBeNull();
    vi.advanceTimersByTime(100);
    const { room } = bySeat[0];
    expect(room.game!.dice).not.toBeNull();
    expect(room.game!.currentPlayer).toBe(seat);
    expect(room.log.some((entry) => /ran out of time/.test(entry.text))).toBe(false);
    // The next step gets the ordinary limit.
    expect(room.timeLeftMs).toBe(30_000);
  });

  it('rolls even when the game has no time limit, and then leaves the turn untimed', () => {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(11) });
    const { bySeat } = started(hub, 2);
    const seat = bySeat[0].room.game!.currentPlayer;
    vi.advanceTimersByTime(5_000);
    expect(bySeat[0].room.game!.dice).not.toBeNull();
    expect(bySeat[0].room.timeLeftMs).toBeNull();
    vi.advanceTimersByTime(10 * 60_000);
    expect(bySeat[0].room.game!.currentPlayer).toBe(seat);
  });

  it('does not roll while the game is paused', () => {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(11) });
    const { conns, bySeat } = started(hub, 2, { turnSeconds: 30 });
    vi.advanceTimersByTime(2_000);
    hub.handle(conns[0], { t: 'pause', paused: true });
    vi.advanceTimersByTime(60_000);
    expect(bySeat[0].room.game!.dice).toBeNull();
    hub.handle(conns[0], { t: 'pause', paused: false });
    vi.advanceTimersByTime(5_000);
    expect(bySeat[0].room.game!.dice).not.toBeNull();
  });
});

describe('the turn clock while trading', () => {
  afterEach(() => vi.useRealTimers());

  /** Two players with nine of everything, seat `me` ready to trade with ten seconds of thirty used. */
  function trading(turnSeconds = 30) {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(11) });
    const { conns, bySeat, code } = started(hub, 2, { turnSeconds });
    const room = () => bySeat[0].room;
    for (let i = 0; i < 20 && room().game!.phase !== 'main'; i++) {
      const conn = bySeat.find((c) => c.room.legal.length > 0)!;
      hub.handle(conn, { t: 'action', action: conn.room.legal[0] });
    }
    const state = (hub as unknown as { rooms: Map<string, { state: GameState }> }).rooms.get(code)!.state;
    for (const p of state.players) for (const r of RESOURCES) p.resources[r] = 9;
    const me = room().game!.currentPlayer;
    const act = (seat: number, action: Record<string, unknown>) => {
      hub.handle(bySeat[seat], { t: 'action', action: { ...action, player: seat } as Action });
      expect(bySeat[seat].lastError).toBeNull();
    };
    const offer = (n = 1) => act(me, { type: 'offerTrade', give: { wood: n }, want: { ore: 1 } });
    vi.advanceTimersByTime(10_000);
    return { hub, conns, room, me, other: 1 - me, act, offer };
  }

  it('stands still while an offer is open, and a cancelled offer adds nothing', () => {
    const { room, me, other, act, offer } = trading();
    offer();
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: true });
    vi.advanceTimersByTime(8_000);
    act(other, { type: 'respondTrade', accept: false });
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: true });
    offer(2);
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: true });
    act(me, { type: 'cancelTrade' });
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: false });
    vi.advanceTimersByTime(20_000);
    expect(room().game!.currentPlayer).toBe(other);
  });

  it('adds five seconds for a trade with a player or the bank, never past the full limit', () => {
    const { room, me, other, act, offer } = trading();
    offer();
    vi.advanceTimersByTime(3_000);
    act(other, { type: 'respondTrade', accept: true });
    act(me, { type: 'confirmTrade', with: other });
    expect(room()).toMatchObject({ timeLeftMs: 25_000, clockHeld: false });
    act(me, { type: 'bankTrade', give: 'brick', want: 'ore' });
    expect(room().timeLeftMs).toBe(30_000);
    act(me, { type: 'bankTrade', give: 'brick', want: 'ore' });
    expect(room().timeLeftMs).toBe(30_000);
  });

  it('waits for at most one time limit per turn, over all offers together', () => {
    const { room, me, other, act, offer } = trading();
    offer();
    vi.advanceTimersByTime(18_000);
    act(me, { type: 'cancelTrade' });
    offer();
    vi.advanceTimersByTime(12_000);
    // Thirty seconds of waiting are used up: the clock runs again with the offer still open.
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: false });
    expect(room().game!.trade).not.toBeNull();
    act(me, { type: 'cancelTrade' });
    offer();
    vi.advanceTimersByTime(5_000);
    offer(2);
    expect(room()).toMatchObject({ timeLeftMs: 15_000, clockHeld: false });
    vi.advanceTimersByTime(15_000);
    expect(room().game!.currentPlayer).toBe(other);
  });

  it('goes back to full on a build, even with an offer open', () => {
    const { room, me, act, offer } = trading();
    offer();
    act(me, { type: 'buyDevCard' });
    expect(room()).toMatchObject({ timeLeftMs: 30_000, clockHeld: true });
    act(me, { type: 'cancelTrade' });
    expect(room()).toMatchObject({ timeLeftMs: 30_000, clockHeld: false });
  });

  it('keeps its place when the whole game is paused during an offer', () => {
    const { hub, conns, room, me, act, offer } = trading();
    offer();
    vi.advanceTimersByTime(10_000);
    hub.handle(conns[0], { t: 'pause', paused: true });
    // Longer than five time limits: the pause must not eat into the turn.
    vi.advanceTimersByTime(10 * 60_000);
    hub.handle(conns[0], { t: 'pause', paused: false });
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: true });
    vi.advanceTimersByTime(20_000);
    expect(room()).toMatchObject({ timeLeftMs: 20_000, clockHeld: false });
    act(me, { type: 'buyDevCard' });
    expect(room().timeLeftMs).toBe(30_000);
  });

  it('leaves a game without a time limit untimed', () => {
    const { room, me, act, offer } = trading(0);
    offer();
    expect(room()).toMatchObject({ timeLeftMs: null, clockHeld: false });
    act(me, { type: 'cancelTrade' });
    act(me, { type: 'bankTrade', give: 'brick', want: 'ore' });
    expect(room().timeLeftMs).toBeNull();
  });
});

describe('a player who is connected but not playing', () => {
  it('gets short turns after running out of time twice, and normal ones again after making a move', () => {
    vi.useFakeTimers();
    try {
      const hub = new Hub({ randomInt: seededInt(11) });
      const { bySeat } = started(hub, 2, { turnSeconds: 30 });
      const watch = bySeat[1];
      const wait = (until: () => boolean) => {
        for (let i = 0; i < 200 && !until(); i++) vi.advanceTimersByTime(1_000);
        expect(until()).toBe(true);
      };
      const rolled = () => watch.room.game!.phase !== 'roll';
      const idleTurn = () => wait(() => watch.room.game!.currentPlayer === 1);
      // Seat 0 does nothing for two whole turns: rolled for, then ended for.
      expect(watch.room.game!.currentPlayer).toBe(0);
      wait(rolled);
      expect(watch.room.timeLeftMs).toBeGreaterThan(20_000);
      idleTurn();
      playTurn(hub, bySeat, 1);
      idleTurn();
      playTurn(hub, bySeat, 1);
      // Their next turn is on the short clock.
      expect(watch.room.game!.currentPlayer).toBe(0);
      wait(rolled);
      expect(watch.room.timeLeftMs).toBeLessThanOrEqual(8_000);
      expect(watch.room.log.some((entry) => /short/i.test(entry.text))).toBe(true);
      idleTurn();
      playTurn(hub, bySeat, 1);
      // They wake up and roll: back to normal time.
      hub.handle(bySeat[0], { t: 'action', action: { type: 'rollDice', player: 0 } });
      expect(watch.room.timeLeftMs).toBeGreaterThan(20_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('moving a seat to another browser', () => {
  it('lets the seat owner hand it over once with a key', () => {
    const hub = new Hub({ randomInt: seededInt(3) });
    const { conns, bySeat, code } = started(hub, 2);
    const old = bySeat[1];
    const oldId = conns.indexOf(old) === 0 ? 'client-000' : 'client-001';
    hub.handle(old, { t: 'seatKey' });
    const reply = old.messages[old.messages.length - 1];
    if (reply.t !== 'seatKey') throw new Error('no key');
    expect(reply.key).toMatch(/^[0-9a-f]{32}$/);

    const stranger = new FakeConn();
    hub.handle(stranger, { t: 'claim', code, key: 'f'.repeat(32), clientId: 'client-new' });
    expect(stranger.lastError).toMatch(/link/i);

    const moved = new FakeConn();
    hub.handle(moved, { t: 'claim', code, key: reply.key, clientId: 'client-new' });
    expect(moved.room.you).toBe(1);
    expect(moved.room.members[1].connected).toBe(true);
    expect(old.messages.some((m) => m.t === 'left')).toBe(true);

    // The key works once, and the old browser no longer owns the seat.
    const again = new FakeConn();
    hub.handle(again, { t: 'claim', code, key: reply.key, clientId: 'client-third' });
    expect(again.lastError).toMatch(/link/i);
    const back = new FakeConn();
    hub.handle(back, { t: 'join', code, name: 'P', clientId: oldId });
    expect(back.lastError).toBeTruthy();
    // The new browser can refresh and come back by itself.
    const refreshed = new FakeConn();
    hub.handle(refreshed, { t: 'join', code, name: 'x', clientId: 'client-new' });
    expect(refreshed.room.you).toBe(1);
  });
});

describe('telling browsers which version is running', () => {
  it('puts the build in the answer to a ping', () => {
    const hub = new Hub({ build: 'abc123' });
    const conn = new FakeConn();
    hub.handle(conn, { t: 'ping' });
    expect(conn.messages).toEqual([{ t: 'pong', inRoom: false, build: 'abc123' }]);
  });
});
