import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESOURCES, type ClientMessage, type RoomView, type ServerMessage } from '@hexsettle/engine';
import { Hub, type Conn, type HubEvent } from '../src/hub';
import type { RoomStore, SavedRoom } from '../src/roomStore';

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

/** A repeatable stand-in for the server's randomness, so these games play out the same every run. */
function seededInt(seed: number) {
  let x = seed;
  return (n: number) => {
    x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff;
    return x % n;
  };
}

function seated(hub: Hub, count: number) {
  const conns = Array.from({ length: count }, () => new FakeConn());
  hub.handle(conns[0], { t: 'create', name: 'Host', clientId: 'client-000' } satisfies ClientMessage);
  const code = conns[0].room.code;
  for (let i = 1; i < count; i++) {
    hub.handle(conns[i], { t: 'join', code, name: `P${i}`, clientId: `client-00${i}` });
  }
  return { conns, code };
}

describe('rooms', () => {
  it('creates a room, lets people join, and keeps the host in charge', () => {
    const hub = new Hub();
    const { conns, code } = seated(hub, 3);
    expect(code).toMatch(/^[A-Z]{4}$/);
    expect(conns[2].room.members.map((m) => m.name)).toEqual(['Host', 'P1', 'P2']);
    expect(conns[1].room.you).toBe(1);

    hub.handle(conns[1], { t: 'options', options: { victoryPoints: 12 } });
    expect(conns[1].lastError).toMatch(/host/i);
    hub.handle(conns[0], { t: 'options', options: { victoryPoints: 12, map: 'huge', discardLimit: 999 } });
    expect(conns[2].room.options).toMatchObject({ victoryPoints: 12, map: 'huge', discardLimit: 7 });

    hub.handle(conns[1], { t: 'start' });
    expect(conns[1].lastError).toMatch(/host/i);
    hub.handle(new FakeConn(), { t: 'join', code: 'ZZZZ', name: 'X', clientId: 'client-zzz' });
  });

  it('lets the host limit how many can play, counting bots', () => {
    const hub = new Hub();
    const { conns, code } = seated(hub, 2);
    hub.handle(conns[0], { t: 'options', options: { maxPlayers: 3, public: true } });
    expect(conns[1].room.options.maxPlayers).toBe(3);
    hub.handle(conns[0], { t: 'addBot' });
    hub.handle(conns[0], { t: 'addBot' });
    expect(conns[0].lastError).toMatch(/full/);
    const late = new FakeConn();
    hub.handle(late, { t: 'join', code, name: 'Late', clientId: 'client-late' });
    expect(late.lastError).toMatch(/full/);
    // A full game drops off the public list, and quick play opens a new one instead.
    hub.handle(late, { t: 'quickPlay', name: 'Late', clientId: 'client-late' });
    expect(late.room.code).not.toBe(code);
    // The limit cannot go below the seats already taken.
    hub.handle(conns[0], { t: 'options', options: { maxPlayers: 2 } });
    expect(conns[0].room.options.maxPlayers).toBe(3);
    expect(conns[0].room.members).toHaveLength(3);
  });

  it('gives every player the number of pieces the host chose', () => {
    const hub = new Hub();
    const { conns } = seated(hub, 2);
    hub.handle(conns[0], { t: 'options', options: { roads: 20, settlements: 3, cities: 0 } });
    hub.handle(conns[0], { t: 'options', options: { roads: 99, settlements: 1, cities: -1 } });
    expect(conns[1].room.options).toMatchObject({ roads: 20, settlements: 3, cities: 0 });
    hub.handle(conns[0], { t: 'start' });
    expect(conns[1].room.game!.config.pieces).toEqual({ roads: 20, settlements: 3, cities: 0 });
    expect(conns[1].room.game!.players[0]).toMatchObject({ roadsLeft: 20, settlementsLeft: 3, citiesLeft: 0 });
  });

  it('caps the number of games, making room by dropping an abandoned one', () => {
    const hub = new Hub({ maxRooms: 2 });
    const first = seated(hub, 2);
    hub.handle(first.conns[0], { t: 'start' });
    seated(hub, 1);
    const third = new FakeConn();
    hub.handle(third, { t: 'create', name: 'Late', clientId: 'client-late' });
    expect(third.lastError).toMatch(/full/);
    // Everyone walks away from the started game; it is now the one to drop.
    first.conns.forEach((c) => hub.disconnect(c));
    expect(hub.roomCount).toBe(2);
    hub.handle(third, { t: 'create', name: 'Late', clientId: 'client-late' });
    expect(third.room.status).toBe('lobby');
    expect(hub.roomCount).toBe(2);
  });

  it('lets the host remove a player from the lobby, and hides the bank unless asked to show it', () => {
    const hub = new Hub();
    const { conns } = seated(hub, 3);
    hub.handle(conns[1], { t: 'kick', seat: 2 });
    expect(conns[1].lastError).toMatch(/host/i);
    hub.handle(conns[0], { t: 'kick', seat: 0 });
    expect(conns[0].lastError).toMatch(/cannot be removed/);
    hub.handle(conns[0], { t: 'kick', seat: 1 });
    expect(conns[0].room.members.map((m) => m.name)).toEqual(['Host', 'P2']);
    expect(conns[1].messages.some((m) => m.t === 'left')).toBe(true);
    expect(conns[1].lastError).toMatch(/removed/);

    expect(conns[0].room.options.hideBank).toBe(true);
    hub.handle(conns[0], { t: 'start' });
    expect(conns[2].room.game).toMatchObject({ bank: null, devDeckCount: null });

    const other = new Hub({ randomInt: seededInt(5) });
    const shown = seated(other, 3).conns;
    other.handle(shown[0], { t: 'options', options: { hideBank: false } });
    other.handle(shown[0], { t: 'start' });
    expect(shown[2].room.game!.bank).not.toBeNull();
    expect(shown[2].room.game!.devDeckCount).not.toBeNull();
  });

  it('hands an absent seat to a bot, and gives it back when its owner returns', () => {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(5) });
    const { conns, code } = seated(hub, 3);
    hub.handle(conns[0], { t: 'start' });
    const seatOf = (name: string) => conns[0].room.members.find((m) => m.name === name)!.seat;
    const p1 = seatOf('P1');
    const p2 = seatOf('P2');

    // Someone who is still here cannot be replaced by another player, and only the host removes for good.
    hub.handle(conns[1], { t: 'botTakeover', seat: p2 });
    expect(conns[1].lastError).toMatch(/still here/);
    hub.handle(conns[1], { t: 'botTakeover', seat: p2, forGood: true });
    expect(conns[1].lastError).toMatch(/host/i);

    hub.disconnect(conns[2]);
    hub.handle(conns[1], { t: 'botTakeover', seat: p2 });
    expect(conns[0].room.members[p2]).toMatchObject({ name: 'P2', bot: true, standIn: true, connected: true });
    // The bot really plays: let time pass and the game moves on without P2.
    const turnBefore = conns[0].room.game!.setup?.index ?? -1;
    vi.advanceTimersByTime(60_000);
    const view = conns[0].room.game!;
    expect(view.setup === null || view.setup.index > turnBefore || view.currentPlayer !== p2).toBe(true);

    const back = new FakeConn();
    hub.handle(back, { t: 'join', code, name: 'P2', clientId: 'client-002' });
    expect(back.room.you).toBe(p2);
    expect(back.room.members[p2]).toMatchObject({ bot: false, connected: true });
    expect(back.room.members[p2].standIn).toBeUndefined();
    expect(back.room.log.some((l) => /is back/.test(l.text))).toBe(true);

    // Removed for good: the seat stays a bot and the old key no longer opens it.
    hub.handle(conns[0], { t: 'botTakeover', seat: p1, forGood: true });
    expect(conns[1].messages.some((m) => m.t === 'left')).toBe(true);
    expect(conns[0].room.members[p1]).toMatchObject({ bot: true });
    expect(conns[0].room.members[p1].standIn).toBeUndefined();
    const again = new FakeConn();
    hub.handle(again, { t: 'join', code, name: 'P1', clientId: 'client-001' });
    expect(again.lastError).toMatch(/already started/);
  });

  it('honours the build-between-turns setting: off, on, and auto by table size', () => {
    const phaseFor = (players: number, setting: 'auto' | boolean | undefined) => {
      const hub = new Hub();
      const { conns } = seated(hub, players);
      if (setting !== undefined) hub.handle(conns[0], { t: 'options', options: { specialBuildPhase: setting } });
      hub.handle(conns[0], { t: 'start' });
      return conns[1].room.game!.config.specialBuildPhase;
    };
    expect(phaseFor(6, false)).toBe(false);
    expect(phaseFor(3, true)).toBe(true);
    // Left alone it is off, whatever the table size.
    expect(phaseFor(4, undefined)).toBe(false);
    expect(phaseFor(8, undefined)).toBe(false);
    // "auto" is on from five players, off below.
    expect(phaseFor(4, 'auto')).toBe(false);
    expect(phaseFor(5, 'auto')).toBe(true);
  });

  it('never opens a build phase between turns when the setting is off', () => {
    vi.useFakeTimers();
    const hub = new Hub({ randomInt: seededInt(9), botDelayMs: 1, botQuickDelayMs: 1 });
    const host = new FakeConn();
    hub.handle(host, { t: 'create', name: 'Host', clientId: 'client-000' });
    for (let i = 0; i < 5; i++) hub.handle(host, { t: 'addBot' });
    hub.handle(host, { t: 'options', options: { specialBuildPhase: false, turnSeconds: 15, victoryPoints: 6 } });
    hub.handle(host, { t: 'start' });
    const phases = new Set<string>();
    for (let i = 0; i < 4000 && host.room.status === 'playing'; i++) {
      vi.advanceTimersByTime(500);
      phases.add(host.room.game!.phase);
    }
    expect(host.room.game!.turnNumber).toBeGreaterThan(20);
    expect(phases.has('main')).toBe(true);
    expect(phases.has('specialBuild')).toBe(false);
  });

  it('carries chat between players, tidied and rate limited', () => {
    vi.useFakeTimers();
    const hub = new Hub();
    const { conns, code } = seated(hub, 2);
    hub.handle(conns[1], { t: 'chat', text: '  hello\n\tthere  ' });
    hub.handle(conns[0], { t: 'chat', text: 'x'.repeat(1000) });
    hub.handle(conns[0], { t: 'chat', text: '   ' });
    expect(conns[0].room.chat.map((c) => [c.name, c.text.length])).toEqual([['P1', 11], ['Host', 240]]);
    expect(conns[0].room.chat[0]).toMatchObject({ seat: 1, text: 'hello there' });

    const watcher = new FakeConn();
    hub.handle(watcher, { t: 'watch', code });
    expect(watcher.room.chat).toHaveLength(2);
    hub.handle(watcher, { t: 'chat', text: 'hi' });
    expect(watcher.lastError).toMatch(/Only players/);

    for (let i = 0; i < 10; i++) hub.handle(conns[1], { t: 'chat', text: `spam ${i}` });
    expect(conns[1].lastError).toMatch(/too quickly/);
    expect(conns[0].room.chat).toHaveLength(7);
    vi.advanceTimersByTime(10_000);
    hub.handle(conns[1], { t: 'chat', text: 'ok now' });
    expect(conns[0].room.chat.at(-1)!.text).toBe('ok now');

    // Chat carries on into the game, and each line still belongs to its writer after seats are shuffled.
    for (const seed of [1, 2, 3, 4]) {
      const shuffled = new Hub({ randomInt: seededInt(seed) });
      const table = seated(shuffled, 3);
      table.conns.forEach((c, i) => shuffled.handle(c, { t: 'chat', text: `from ${i}` }));
      shuffled.handle(table.conns[0], { t: 'start' });
      shuffled.handle(table.conns[0], { t: 'chat', text: 'good luck' });
      table.conns.forEach((c, i) => {
        expect(c.room.chat.find((entry) => entry.text === `from ${i}`)!.seat).toBe(c.room.you);
      });
      expect(table.conns[1].room.chat.at(-1)).toMatchObject({ name: 'Host', text: 'good luck', seat: table.conns[0].room.you });
      expect(JSON.stringify(table.conns[1].room.chat)).not.toContain('client-');
    }
    vi.useRealTimers();
  });

  it('passes the host on and closes empty rooms', () => {
    const hub = new Hub();
    const { conns } = seated(hub, 2);
    hub.disconnect(conns[0]);
    expect(conns[1].room.members.map((m) => m.name)).toEqual(['P1']);
    expect(conns[1].room.host).toBe(0);
    hub.disconnect(conns[1]);
    expect(hub.roomCount).toBe(0);
  });

  it('plays a whole game, showing each player only their own hand', () => {
    const hub = new Hub({ randomInt: seededInt(7) });
    const { conns, code } = seated(hub, 4);
    const watcher = new FakeConn();
    hub.handle(watcher, { t: 'watch', code });
    hub.handle(conns[0], { t: 'start' });
    expect(conns[0].room.status).toBe('playing');
    expect(conns[0].room.game!.board.hexes).toHaveLength(19);

    let steps = 0;
    while (conns[0].room.status === 'playing' && steps < 30_000) {
      const actor = conns.find((c) => c.room.legal.length > 0)!;
      const legal = actor.room.legal;
      // Build when possible so the game ends; otherwise take the last option (end turn).
      // Build when possible so the game ends, but stop laying roads before they eat every
      // brick a settlement needs; otherwise take the last option (end turn).
      const me = actor.room.game!.players[actor.room.you!];
      const pick =
        legal.find((a) => a.type === 'buildCity' || a.type === 'placeSettlement') ??
        legal.find((a) => a.type === 'buyDevCard' || a.type === 'playKnight') ??
        legal.find((a) => a.type === 'placeRoad' && (actor.room.game!.phase === 'setup' || me.roadsLeft > 9)) ??
        legal[legal.length - 1];
      hub.handle(actor, { t: 'action', action: pick });
      expect(actor.lastError).toBeNull();
      steps += 1;

      if (steps % 50 === 0) {
        for (const conn of conns) {
          const { game, you } = conn.room;
          for (const p of game!.players) {
            const mine = p.id === you || game!.phase === 'gameOver';
            expect(p.resources !== undefined).toBe(mine);
          }
          expect(JSON.stringify(conn.room)).not.toContain('client-00');
        }
        expect(watcher.room.game!.players.every((p) => p.resources === undefined || watcher.room.status === 'finished')).toBe(true);
      }
    }
    expect(conns[0].room.status).toBe('finished');
    expect(conns[0].room.log.at(-1)!.text).toMatch(/wins the game/);

    hub.handle(conns[0], { t: 'backToLobby' });
    expect(conns[3].room.status).toBe('lobby');
    expect(conns[3].room.game).toBeNull();
  });

  it('ignores the seat a client claims and rejects moves out of turn', () => {
    const hub = new Hub();
    const { conns } = seated(hub, 2);
    hub.handle(conns[0], { t: 'start' });
    const waiting = conns.find((c) => c.room.legal.length === 0)!;
    const acting = conns.find((c) => c.room.legal.length > 0)!;
    const move = acting.room.legal[0];
    hub.handle(waiting, { t: 'action', action: move });
    expect(waiting.lastError).toMatch(/not your turn/i);
    hub.handle(waiting, { t: 'action', action: null as never });
    expect(waiting.lastError).toBeTruthy();
    hub.handle(acting, { t: 'action', action: { ...move, player: waiting.room.you! } });
    expect(acting.lastError).toBeNull();
  });

  it('holds a seat through a disconnect and gives it back to the same browser', () => {
    const hub = new Hub();
    const { conns, code } = seated(hub, 3);
    hub.handle(conns[0], { t: 'start' });
    const seat = conns[1].room.you!;
    hub.disconnect(conns[1]);
    expect(conns[0].room.members[seat].connected).toBe(false);

    const stranger = new FakeConn();
    hub.handle(stranger, { t: 'join', code, name: 'New', clientId: 'client-new' });
    expect(stranger.lastError).toMatch(/already started/);

    const back = new FakeConn();
    hub.handle(back, { t: 'join', code: code.toLowerCase(), name: 'P1', clientId: 'client-001' });
    expect(back.room.you).toBe(seat);
    expect(conns[0].room.members[seat].connected).toBe(true);
  });

  describe('bots', () => {
    afterEach(() => vi.useRealTimers());

    it('lets the host add and remove bots, and closes a room with only bots left', () => {
      const hub = new Hub();
      const { conns } = seated(hub, 2);
      hub.handle(conns[1], { t: 'addBot' });
      expect(conns[1].lastError).toMatch(/host/i);
      hub.handle(conns[0], { t: 'addBot' });
      hub.handle(conns[0], { t: 'addBot' });
      expect(conns[0].room.members.map((m) => m.bot)).toEqual([false, false, true, true]);
      hub.handle(conns[0], { t: 'removeBot', seat: 1 });
      expect(conns[0].lastError).toMatch(/not a bot/);
      hub.handle(conns[0], { t: 'removeBot', seat: 2 });
      expect(conns[1].room.members).toHaveLength(3);
      hub.disconnect(conns[0]);
      expect(conns[1].room.host).toBe(0);
      hub.disconnect(conns[1]);
      expect(hub.roomCount).toBe(0);
    });

    it('plays a full game of one person against three bots', () => {
      vi.useFakeTimers();
      const errors = vi.spyOn(console, 'error');
      const hub = new Hub({ randomInt: seededInt(3) });
      const human = new FakeConn();
      hub.handle(human, { t: 'create', name: 'Solo', clientId: 'client-solo' });
      for (let i = 0; i < 3; i++) hub.handle(human, { t: 'addBot' });
      hub.handle(human, { t: 'start' });
      expect(human.room.members.filter((m) => m.bot)).toHaveLength(3);

      let offered = false;
      for (let i = 0; i < 20_000 && human.room.status === 'playing'; i++) {
        const { legal, game, you } = human.room;
        if (legal.length === 0) {
          vi.advanceTimersByTime(1000);
          continue;
        }
        // Offer one trade so the bots' answers are exercised too.
        const hand = game!.players[you!].resources!;
        const give = RESOURCES.find((r) => hand[r] > 0);
        if (!offered && give && game!.phase === 'main' && game!.currentPlayer === you && !game!.trade) {
          offered = true;
          const want = RESOURCES.find((r) => r !== give)!;
          hub.handle(human, { t: 'action', action: { type: 'offerTrade', player: you!, give: { [give]: 1 }, want: { [want]: 1 } } });
          vi.advanceTimersByTime(3000);
          expect(Object.keys(human.room.game!.trade!.responses)).toHaveLength(3);
          hub.handle(human, { t: 'action', action: { type: 'cancelTrade', player: you! } });
          continue;
        }
        const pick =
          legal.find((a) => a.type === 'respondTrade' && !a.accept) ??
          legal.find((a) => a.type === 'buildCity' || a.type === 'placeSettlement') ??
          legal.find((a) => a.type === 'placeRoad') ??
          legal[legal.length - 1];
        hub.handle(human, { t: 'action', action: pick });
        expect(human.lastError).toBeNull();
      }
      expect(offered).toBe(true);
      expect(human.room.status).toBe('finished');
      expect(errors).not.toHaveBeenCalled();
    });
  });

  describe('turn clock', () => {
    afterEach(() => vi.useRealTimers());

    it('moves for a player who runs out of time', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(5) });
      const { conns } = seated(hub, 2);
      hub.handle(conns[0], { t: 'options', options: { setupSeconds: 30 } });
      hub.handle(conns[0], { t: 'start' });
      expect(conns[0].room.timeLeftMs).toBe(30_000);

      // Nobody touches anything: the whole setup is placed for them, a settlement and road per time limit
      // (a shorter one once a player has let the clock run out twice).
      const phase = () => conns[0].room.game!.phase;
      for (let i = 0; i < 120 && phase() === 'setup'; i++) vi.advanceTimersByTime(1_000);
      const afterSetup = conns[0].room;
      expect(afterSetup.game!.phase).toBe('roll');
      expect(afterSetup.game!.buildings.filter(Boolean)).toHaveLength(4);
      expect(afterSetup.log.some((entry) => /ran out of time/.test(entry.text))).toBe(true);

      // Then the dice are rolled for them, and after another limit the turn ends.
      const first = afterSetup.game!.currentPlayer;
      for (let i = 0; i < 30 && conns[0].room.game!.dice === null; i++) vi.advanceTimersByTime(1_000);
      expect(conns[0].room.game!.dice).not.toBeNull();
      expect(conns[0].room.game!.currentPlayer).toBe(first);
      for (let i = 0; i < 120 && conns[0].room.game!.currentPlayer === first; i++) vi.advanceTimersByTime(1_000);
      expect(conns[0].room.game!.currentPlayer).not.toBe(first);
    });

    it('times starting placements separately, and moving a settlement wins no extra time', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(5) });
      const { conns } = seated(hub, 2);
      hub.handle(conns[0], { t: 'options', options: { turnSeconds: 15, setupSeconds: 999 } });
      expect(conns[0].room.options.setupSeconds).toBe(60);
      hub.handle(conns[0], { t: 'options', options: { setupSeconds: 120 } });
      hub.handle(conns[0], { t: 'start' });
      expect(conns[0].room.timeLeftMs).toBe(120_000);

      const actor = conns.find((c) => c.room.legal.length > 0)!;
      const you = actor.room.you!;
      const place = () => hub.handle(actor, { t: 'action', action: actor.room.legal.find((a) => a.type === 'placeSettlement')! });
      vi.advanceTimersByTime(50_000);
      place();
      const first = actor.room.game!.setup!.lastVertex;
      // The road step runs on the same clock as the settlement did.
      expect(actor.room.timeLeftMs).toBe(70_000);
      expect(actor.room.legal.some((a) => a.type === 'takeBackSettlement')).toBe(true);

      vi.advanceTimersByTime(20_000);
      hub.handle(actor, { t: 'action', action: { type: 'takeBackSettlement', player: you } });
      expect(actor.room.game!.buildings.filter(Boolean)).toHaveLength(0);
      expect(actor.room.game!.setup).toMatchObject({ step: 'settlement', lastVertex: null });
      expect(actor.room.timeLeftMs).toBe(50_000);
      hub.handle(actor, { t: 'action', action: actor.room.legal.filter((a) => a.type === 'placeSettlement').at(-1)! });
      expect(actor.room.game!.setup!.lastVertex).not.toBe(first);
      expect(actor.room.timeLeftMs).toBe(50_000);

      // Out of time with only the settlement down: the road is placed for them, never a take-back.
      vi.advanceTimersByTime(50_000);
      expect(actor.room.game!.roads.filter((r) => r !== null)).toHaveLength(1);
      expect(actor.room.game!.buildings.filter(Boolean)).toHaveLength(1);
      expect(actor.room.game!.currentPlayer).not.toBe(you);
      // Once the road is down the settlement stays where it is.
      hub.handle(actor, { t: 'action', action: { type: 'takeBackSettlement', player: you } });
      expect(actor.lastError).toMatch(/not your turn/);

      // After setup the ordinary turn limit applies.
      for (let i = 0; i < 3; i++) vi.advanceTimersByTime(120_000);
      expect(conns[0].room.game!.phase).not.toBe('setup');
      expect(conns[0].room.timeLeftMs).toBeLessThanOrEqual(15_000);
    });

    it('resets after each move up to a cap, and can be switched off', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(5) });
      const { conns } = seated(hub, 2);
      hub.handle(conns[0], { t: 'options', options: { turnSeconds: 0, setupSeconds: 0 } });
      hub.handle(conns[0], { t: 'start' });
      expect(conns[0].room.timeLeftMs).toBeNull();
      vi.advanceTimersByTime(10 * 60_000);
      expect(conns[0].room.game!.buildings.filter(Boolean)).toHaveLength(0);

      hub.handle(conns[0], { t: 'leave' });
      const timed = new Hub({ randomInt: seededInt(5) });
      const table = seated(timed, 2);
      timed.handle(table.conns[0], { t: 'options', options: { turnSeconds: 15, specialBuildPhase: false } });
      timed.handle(table.conns[0], { t: 'start' });
      const act = () => {
        const actor = table.conns.find((c) => c.room.legal.length > 0)!;
        timed.handle(actor, { t: 'action', action: actor.room.legal[0] });
        return actor;
      };
      while (table.conns[0].room.game!.phase === 'setup') act();
      // Roll, wait until two seconds remain, then make an offer: a move puts the clock back to full.
      let actor = act();
      while (actor.room.game!.phase !== 'main') actor = act();
      vi.advanceTimersByTime(13_000);
      const you = actor.room.you!;
      const hand = actor.room.game!.players[you].resources!;
      const give = RESOURCES.find((r) => hand[r] > 0)!;
      const want = RESOURCES.find((r) => r !== give)!;
      timed.handle(actor, { t: 'action', action: { type: 'offerTrade', player: you, give: { [give]: 1 }, want: { [want]: 1 } } });
      expect(actor.lastError).toBeNull();
      expect(actor.room.timeLeftMs).toBe(15_000);
      // Keep making moves: the clock keeps resetting, but only until five limits (75s) have passed.
      const offer = () => timed.handle(actor, { t: 'action', action: { type: 'offerTrade', player: you, give: { [give]: 1 }, want: { [want]: 1 } } });
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(14_000);
        offer();
        expect(actor.room.game!.currentPlayer).toBe(you);
      }
      // 13 + 56 = 69 seconds gone, so only 6 are left however fresh the last move was.
      expect(actor.room.timeLeftMs).toBe(6_000);
      vi.advanceTimersByTime(6_000);
      expect(actor.room.game!.currentPlayer).not.toBe(you);
    });
  });

  describe('pause, public games and usage events', () => {
    afterEach(() => vi.useRealTimers());

    it('lets only the host pause, freezes moves and the clock, and resumes where it left off', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(9) });
      const { conns } = seated(hub, 2);
      hub.handle(conns[0], { t: 'addBot', level: 'hard' });
      hub.handle(conns[0], { t: 'start' });
      vi.advanceTimersByTime(4_000);
      const placed = () => conns[0].room.game!.buildings.filter(Boolean).length + conns[0].room.game!.roads.filter((r) => r !== null).length;

      hub.handle(conns[1], { t: 'pause', paused: true });
      expect(conns[1].lastError).toMatch(/host/i);
      hub.handle(conns[0], { t: 'pause', paused: true });
      expect(conns[1].room.paused).toBe(true);
      const frozenLeft = conns[1].room.timeLeftMs;
      const before = placed();

      // Nothing moves while paused: not the clock, not the bot, not a player.
      vi.advanceTimersByTime(5 * 60_000);
      expect(placed()).toBe(before);
      const actor = conns.find((c) => c.room.legal.length > 0);
      if (actor) {
        hub.handle(actor, { t: 'action', action: actor.room.legal[0] });
        expect(actor.lastError).toMatch(/paused/);
      }

      hub.handle(conns[0], { t: 'pause', paused: false });
      expect(conns[1].room.paused).toBe(false);
      if (frozenLeft !== null) expect(conns[1].room.timeLeftMs).toBe(Math.max(frozenLeft, 5_000));
      vi.advanceTimersByTime(60_000);
      expect(placed()).toBeGreaterThan(before);

    });

    it('passes the host role on when the host of a game goes away, so the table can still pause and resume', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(9), hostGraceMs: 30_000 });
      const { conns, code } = seated(hub, 3);
      hub.handle(conns[0], { t: 'start' });
      const nameOfHost = (c: FakeConn) => c.room.members[c.room.host].name;
      hub.handle(conns[0], { t: 'pause', paused: true });

      // A dropped connection keeps the role for a while, in case it is a page refresh.
      hub.disconnect(conns[0]);
      vi.advanceTimersByTime(10_000);
      expect(nameOfHost(conns[1])).toBe('Host');
      const back = new FakeConn();
      hub.handle(back, { t: 'join', code, name: 'Host', clientId: 'client-000' });
      vi.advanceTimersByTime(60_000);
      expect(nameOfHost(conns[1])).toBe('Host');

      // Gone for longer, it passes to someone who is here, and the game stays paused for them to resume.
      hub.disconnect(back);
      vi.advanceTimersByTime(31_000);
      expect(nameOfHost(conns[1])).not.toBe('Host');
      expect(conns[1].room.paused).toBe(true);
      const newHost = conns.slice(1).find((c) => c.room.you === c.room.host)!;
      hub.handle(newHost, { t: 'pause', paused: false });
      expect(conns[1].room.paused).toBe(false);
      expect(conns[1].room.log.some((l) => / is now the host/.test(l.text))).toBe(true);

      // The old host comes back as an ordinary player. A host who chooses to leave hands over at once.
      const again = new FakeConn();
      hub.handle(again, { t: 'join', code, name: 'Host', clientId: 'client-000' });
      expect(again.room.you).not.toBe(again.room.host);
      const other = conns.slice(1).find((c) => c !== newHost)!;
      hub.handle(newHost, { t: 'leave' });
      expect(nameOfHost(other)).not.toBe(nameOfHost(newHost));
      expect([other, again].some((c) => c.room.you === c.room.host)).toBe(true);
    });

    it('pauses at a player\'s request once one other player agrees, and leaves resuming to the host', () => {
      vi.useFakeTimers();
      const hub = new Hub({ randomInt: seededInt(9) });
      const { conns } = seated(hub, 3);
      hub.handle(conns[0], { t: 'start' });

      hub.handle(conns[0], { t: 'pauseRequest' });
      expect(conns[0].lastError).toMatch(/host/i);
      hub.handle(conns[1], { t: 'pauseRequest' });
      expect(conns[2].room.pauseRequest).toMatchObject({ seat: conns[1].room.you });
      hub.handle(conns[1], { t: 'pauseAgree' });
      expect(conns[1].lastError).toMatch(/someone else/i);
      hub.handle(conns[2], { t: 'pauseRequest' });
      expect(conns[2].lastError).toMatch(/already asked/);
      expect(conns[2].room.paused).toBe(false);

      hub.handle(conns[2], { t: 'pauseAgree' });
      expect(conns[0].room.paused).toBe(true);
      expect(conns[0].room.pauseRequest).toBeNull();
      hub.handle(conns[1], { t: 'pause', paused: false });
      expect(conns[1].lastError).toMatch(/host/i);
      hub.handle(conns[0], { t: 'pause', paused: false });
      expect(conns[0].room.paused).toBe(false);

      // Not again right away, and an unanswered request lapses.
      hub.handle(conns[1], { t: 'pauseRequest' });
      expect(conns[1].lastError).toMatch(/moment ago/);
      hub.handle(conns[2], { t: 'pauseRequest' });
      expect(conns[0].room.pauseRequest).not.toBeNull();
      vi.advanceTimersByTime(31_000);
      expect(conns[0].room.pauseRequest).toBeNull();
      expect(conns[0].room.paused).toBe(false);
    });

    it('lists public lobbies and sends quick play to the fullest one', () => {
      const hub = new Hub();
      const listed = (conn: FakeConn) => {
        hub.handle(conn, { t: 'list' });
        const last = conn.messages[conn.messages.length - 1];
        return last.t === 'games' ? last.games : [];
      };
      const outsider = new FakeConn();
      const { conns, code } = seated(hub, 2);
      expect(listed(outsider)).toHaveLength(0);

      hub.handle(conns[0], { t: 'options', options: { public: true, dice: 'balanced' } });
      expect(listed(outsider)).toMatchObject([{ code, host: 'Host', players: 2, options: { dice: 'balanced' } }]);

      hub.handle(outsider, { t: 'quickPlay', name: 'Quick', clientId: 'client-quick' });
      expect(outsider.room.code).toBe(code);
      expect(conns[0].room.members.map((m) => m.name)).toEqual(['Host', 'P1', 'Quick']);

      // Once it starts it leaves the list, and quick play opens a fresh public game instead.
      hub.handle(conns[0], { t: 'start' });
      const next = new FakeConn();
      expect(listed(next)).toHaveLength(0);
      hub.handle(next, { t: 'quickPlay', name: 'Next', clientId: 'client-next' });
      expect(next.room.code).not.toBe(code);
      expect(next.room.options.public).toBe(true);
      expect(next.room.host).toBe(next.room.you);
    });

    it('sets bot levels and reports games starting and ending without names', () => {
      const events: HubEvent[] = [];
      const hub = new Hub({ randomInt: seededInt(4), onEvent: (e) => events.push(e) });
      const human = new FakeConn();
      hub.handle(human, { t: 'create', name: 'Secret Name', clientId: 'client-solo' });
      hub.handle(human, { t: 'addBot', level: 'easy' });
      hub.handle(human, { t: 'addBot' });
      const botSeat = human.room.members.find((m) => m.bot)!.seat;
      hub.handle(human, { t: 'setBotLevel', seat: botSeat, level: 'hard' });
      expect(human.room.members.filter((m) => m.bot).map((m) => m.level).sort()).toEqual(['hard', 'normal']);
      hub.handle(human, { t: 'start' });
      expect(events).toEqual([{ type: 'gameStarted', players: 3, humans: 1, bots: 2, hexes: 19, public: false }]);

      // The seat is held after a disconnect; the game counts as abandoned once the room is cleared away.
      hub.disconnect(human);
      expect(events).toHaveLength(1);
      hub.sweep(Date.now() + 13 * 60 * 60 * 1000);
      expect(hub.roomCount).toBe(0);
      expect(events[1]).toMatchObject({ type: 'gameEnded', outcome: 'abandoned', humans: 1, bots: 2 });
      expect(JSON.stringify(events)).not.toContain('Secret');
    });
  });

  describe('saved games', () => {
    afterEach(() => vi.useRealTimers());

    /** Keeps rooms the way the file store does: as text, so nothing live is shared between "restarts". */
    class MemoryStore implements RoomStore {
      files = new Map<string, string>();
      load() {
        return [...this.files.values()].map((text) => JSON.parse(text) as SavedRoom);
      }
      save(room: SavedRoom) {
        this.files.set(room.code, JSON.stringify(room));
      }
      remove(code: string) {
        this.files.delete(code);
      }
      flush() {}
    }

    it('carries a game across a restart: same seats, same hands, bots carry on', () => {
      vi.useFakeTimers();
      const store = new MemoryStore();
      const first = new Hub({ randomInt: seededInt(11), store });
      const { conns, code } = seated(first, 2);
      first.handle(conns[0], { t: 'addBot', level: 'hard' });
      first.handle(conns[0], { t: 'options', options: { turnSeconds: 0, setupSeconds: 0 } });
      first.handle(conns[0], { t: 'start' });
      const play = (hub: Hub, players: FakeConn[], steps: number) => {
        for (let i = 0; i < steps; i++) {
          const actor = players.find((c) => c.room.legal.length > 0);
          if (!actor) {
            vi.advanceTimersByTime(1000);
            continue;
          }
          const legal = actor.room.legal.filter((a) => a.type !== 'takeBackSettlement');
          hub.handle(actor, { t: 'action', action: legal.find((a) => a.type === 'rollDice') ?? legal[legal.length - 1] });
        }
      };
      play(first, conns, 60);
      const before = conns.map((c) => ({ you: c.room.you, hand: c.room.game!.players[c.room.you!].resources, turn: c.room.game!.turnNumber }));
      const logSize = conns[0].room.log.length;
      first.saveAll();

      // The server stops and a new one starts from the same store. Nobody is connected.
      const second = new Hub({ randomInt: seededInt(12), store });
      expect(second.roomCount).toBe(1);
      const back = [new FakeConn(), new FakeConn()];
      second.handle(back[0], { t: 'join', code, name: 'Host', clientId: 'client-000' });
      second.handle(back[1], { t: 'join', code, name: 'P1', clientId: 'client-001' });
      back.forEach((c, i) => {
        expect(c.room.you).toBe(before[i].you);
        expect(c.room.game!.players[c.room.you!].resources).toEqual(before[i].hand);
        expect(c.room.game!.turnNumber).toBe(before[i].turn);
      });
      expect(back[0].room.log.length).toBe(logSize);
      expect(back[0].room.members.find((m) => m.bot)).toMatchObject({ level: 'hard' });

      // A stranger still cannot take a seat, and the game plays on, bot included.
      const stranger = new FakeConn();
      second.handle(stranger, { t: 'join', code, name: 'X', clientId: 'client-xxx' });
      expect(stranger.lastError).toMatch(/already started/);
      play(second, back, 80);
      expect(back[0].room.game!.turnNumber).toBeGreaterThan(before[0].turn + 3);
      expect(back.every((c) => c.lastError === null)).toBe(true);
    });

    it('holds a restored lobby open briefly, then drops whoever did not return', () => {
      vi.useFakeTimers();
      const store = new MemoryStore();
      const first = new Hub({ store });
      const { code } = seated(first, 3);
      first.saveAll();

      const second = new Hub({ store, restoreGraceMs: 60_000 });
      const back = new FakeConn();
      second.handle(back, { t: 'join', code, name: 'P2', clientId: 'client-002' });
      expect(back.room.members).toHaveLength(3);
      vi.advanceTimersByTime(60_000);
      // Only P2 came back, so P2 is now alone and hosting.
      expect(back.room.members.map((m) => m.name)).toEqual(['P2']);
      expect(back.room.host).toBe(0);

      // A lobby nobody returns to disappears, from memory and from the store.
      second.saveAll();
      const third = new Hub({ store, restoreGraceMs: 60_000 });
      expect(third.roomCount).toBe(1);
      vi.advanceTimersByTime(60_000);
      expect(third.roomCount).toBe(0);
      expect(store.files.size).toBe(0);
    });

    it('keeps a lobby seat for a moment when a connection drops, but not when someone leaves', () => {
      vi.useFakeTimers();
      const hub = new Hub({ lobbyGraceMs: 20_000 });
      const host = new FakeConn();
      hub.handle(host, { t: 'create', name: 'Solo', clientId: 'client-solo' });
      hub.handle(host, { t: 'addBot' });
      const code = host.room.code;

      // A refresh: the connection drops and a new one joins with the same key. Lobby and bot survive.
      hub.disconnect(host);
      expect(hub.roomCount).toBe(1);
      const again = new FakeConn();
      hub.handle(again, { t: 'join', code, name: 'Solo', clientId: 'client-solo' });
      expect(again.room.members.map((m) => [m.name, m.connected])).toEqual([['Solo', true], ['Ada', true]]);
      expect(again.room.host).toBe(again.room.you);
      vi.advanceTimersByTime(60_000);
      expect(again.room.members).toHaveLength(2);

      // Someone who drops and stays away loses the seat after the wait.
      const guest = new FakeConn();
      hub.handle(guest, { t: 'join', code, name: 'Guest', clientId: 'client-guest' });
      hub.disconnect(guest);
      expect(again.room.members.find((m) => m.name === 'Guest')).toMatchObject({ connected: false });
      vi.advanceTimersByTime(20_000);
      expect(again.room.members.map((m) => m.name)).toEqual(['Solo', 'Ada']);

      // Choosing to leave gives the seat up at once, and an empty lobby closes after the wait.
      hub.handle(again, { t: 'leave' });
      expect(hub.roomCount).toBe(0);
    });

    it('brings a game saved by the previous version up to date', () => {
      const store = new MemoryStore();
      const first = new Hub({ store });
      const { conns, code } = seated(first, 2);
      first.handle(conns[0], { t: 'start' });
      first.saveAll();
      // What version 1 wrote: no statistics.
      const old = JSON.parse(store.files.get(code)!);
      old.version = 1;
      delete old.state.stats;
      store.files.set(code, JSON.stringify(old));

      const second = new Hub({ store });
      expect(second.roomCount).toBe(1);
      const back = new FakeConn();
      second.handle(back, { t: 'join', code, name: 'Host', clientId: 'client-000' });
      expect(back.room.game!.stats.rolls).toHaveLength(13);
      expect(back.room.game!.stats.produced).toHaveLength(2);
    });

    it('throws away a save it cannot trust', () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const store = new MemoryStore();
      const first = new Hub({ store });
      const { conns, code } = seated(first, 2);
      first.handle(conns[0], { t: 'start' });
      first.saveAll();
      const good = store.files.get(code)!;
      expect(good).toContain('"version":2');
      store.files.set(code, good.replace('"version":2', '"version":0'));
      expect(new Hub({ store }).roomCount).toBe(0);
      expect(store.files.size).toBe(0);
      store.files.set(code, JSON.stringify({ ...JSON.parse(good), state: { nonsense: true } }));
      expect(new Hub({ store }).roomCount).toBe(0);
      expect(errors).toHaveBeenCalledTimes(2);
      errors.mockRestore();
    });
  });
});

describe('keeping devices in step', () => {
  it('numbers each change to a room and answers a ping', () => {
    const hub = new Hub();
    const { conns } = seated(hub, 2);
    const before = conns[0].room.rev;
    hub.handle(conns[0], { t: 'options', options: { victoryPoints: 12 } });
    expect(conns[0].room.rev).toBeGreaterThan(before);
    expect(conns[1].room.rev).toBe(conns[0].room.rev);

    // Up to date: just the answer, no room.
    conns[1].messages = [];
    hub.handle(conns[1], { t: 'ping', rev: conns[0].room.rev });
    expect(conns[1].messages).toEqual([{ t: 'pong', inRoom: true }]);

    // Behind (or holding nothing at all): the room is sent again.
    hub.handle(conns[1], { t: 'ping', rev: before });
    expect(conns[1].room.options.victoryPoints).toBe(12);
    expect(conns[1].room.you).toBe(1);
    conns[1].messages = [];
    hub.handle(conns[1], { t: 'ping' });
    expect(conns[1].messages.map((m) => m.t)).toEqual(['pong', 'room']);

    const stranger = new FakeConn();
    hub.handle(stranger, { t: 'ping', rev: 3 });
    expect(stranger.messages).toEqual([{ t: 'pong', inRoom: false }]);
  });

  it('sends a watcher the room again when they have fallen behind', () => {
    const hub = new Hub();
    const { conns, code } = seated(hub, 2);
    const watcher = new FakeConn();
    hub.handle(watcher, { t: 'watch', code });
    watcher.messages = [];
    hub.handle(watcher, { t: 'ping', rev: -1 });
    expect(watcher.room.you).toBeNull();
    expect(watcher.room.rev).toBe(conns[0].room.rev);
  });

  it('gives a player who was away when their turn began the full time once they are back', () => {
    vi.useFakeTimers();
    try {
      const hub = new Hub({ randomInt: seededInt(7) });
      const { conns, code } = seated(hub, 2);
      hub.handle(conns[0], { t: 'options', options: { setupSeconds: 60 } });
      hub.handle(conns[0], { t: 'start' });
      const first = conns[0].room.game!.currentPlayer;
      const other = 1 - first;
      const seatConn = (seat: number) => conns.find((c) => c.room.you === seat)!;
      // The first player places while the second has lost their connection.
      const away = seatConn(other);
      const awayId = away === conns[0] ? 'client-000' : 'client-001';
      hub.disconnect(away);
      const here = seatConn(first);
      for (let i = 0; i < 2; i++) hub.handle(here, { t: 'action', action: here.room.legal[0] });
      expect(here.room.game!.currentPlayer).toBe(other);
      expect(here.room.timeLeftMs).toBeLessThanOrEqual(8_000);

      vi.advanceTimersByTime(3_000);
      const back = new FakeConn();
      hub.handle(back, { t: 'join', code, name: 'Back', clientId: awayId });
      expect(back.room.you).toBe(other);
      expect(back.room.timeLeftMs).toBeGreaterThan(50_000);
      expect(back.room.timeLeftMs).toBeLessThanOrEqual(57_000);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('map types', () => {
  it('starts a game on the map type the host chose', () => {
    const hub = new Hub({ randomInt: seededInt(4) });
    const { conns } = seated(hub, 3);
    hub.handle(conns[0], { t: 'options', options: { mapStyle: 'castle' as never } });
    expect(conns[0].room.options.mapStyle).toBe('classic');
    hub.handle(conns[0], { t: 'options', options: { mapStyle: 'ring', map: 'medium' } });
    expect(conns[1].room.options.mapStyle).toBe('ring');
    hub.handle(conns[0], { t: 'start' });
    const game = conns[1].room.game!;
    expect(game.config.mapStyle).toBe('ring');
    // The medium ring: 37 hexes with the middle seven taken out.
    expect(game.board.hexes).toHaveLength(30);
    expect(game.board.rows).toEqual([4, 5, 6, 7, 6, 5, 4]);
  });
});

describe('auto-declining trades', () => {
  afterEach(() => vi.useRealTimers());

  it('turns down offers from a chosen player, and stops when switched off', () => {
    const hub = new Hub({ randomInt: seededInt(9) });
    const { conns } = seated(hub, 3);
    hub.handle(conns[0], { t: 'options', options: { turnSeconds: 0, setupSeconds: 0, specialBuildPhase: false } });
    hub.handle(conns[0], { t: 'start' });
    const act = () => {
      const actor = conns.find((c) => c.room.legal.length > 0)!;
      hub.handle(actor, { t: 'action', action: actor.room.legal[0] });
      return actor;
    };
    while (conns[0].room.game!.phase === 'setup') act();
    let actor = act();
    while (actor.room.game!.phase !== 'main') actor = act();
    const from = actor.room.you!;
    const [blocker, other] = conns.filter((c) => c !== actor);
    const hand = actor.room.game!.players[from].resources!;
    const give = RESOURCES.find((r) => hand[r] > 0)!;
    const want = RESOURCES.find((r) => r !== give)!;
    const offer = () => hub.handle(actor, { t: 'action', action: { type: 'offerTrade', player: from, give: { [give]: 1 }, want: { [want]: 1 } } });

    hub.handle(blocker, { t: 'autoDecline', seat: blocker.room.you!, on: true });
    expect(blocker.lastError).toMatch(/another player/);
    hub.handle(blocker, { t: 'autoDecline', seat: from, on: true });
    expect(blocker.room.autoDecline).toEqual([from]);
    expect(other.room.autoDecline).toEqual([]);

    offer();
    expect(actor.lastError).toBeNull();
    const responses = () => actor.room.game!.trade!.responses;
    expect(responses()[blocker.room.you!]).toBe(false);
    expect(responses()[other.room.you!]).toBeUndefined();

    // Switched off, the next offer waits for an answer again.
    hub.handle(blocker, { t: 'autoDecline', seat: from, on: false });
    expect(blocker.room.autoDecline).toEqual([]);
    offer();
    expect(responses()[blocker.room.you!]).toBeUndefined();

    // Switched on while an offer is waiting, it is answered at once.
    hub.handle(blocker, { t: 'autoDecline', seat: from, on: true });
    expect(responses()[blocker.room.you!]).toBe(false);
  });

  it('remembers the choice across a restart', () => {
    let saved: SavedRoom | null = null;
    const store: RoomStore = { load: () => (saved ? [saved] : []), save: (room) => void (saved = JSON.parse(JSON.stringify(room))), remove: () => void (saved = null), flush: () => {} };
    const hub = new Hub({ randomInt: seededInt(9), store });
    const { conns, code } = seated(hub, 2);
    hub.handle(conns[0], { t: 'start' });
    const you = conns[1].room.you!;
    hub.handle(conns[1], { t: 'autoDecline', seat: 1 - you, on: true });

    const again = new Hub({ randomInt: seededInt(9), store });
    const back = new FakeConn();
    again.handle(back, { t: 'join', code, name: 'P1', clientId: 'client-001' });
    expect(back.room.autoDecline).toEqual([1 - you]);
  });
});
