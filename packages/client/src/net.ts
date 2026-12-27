import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, OpenGame, RoomView, ServerMessage } from '@hexsettle/engine';

const NAME_KEY = 'hexsettle.name';
const CLIENT_KEY = 'hexsettle.clientId';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse storage; the game still works for this visit.
  }
}

/** A secret that identifies this browser, so a refresh gets its seat back. */
export function clientId(): string {
  // Kept in memory too: where storage is refused, a new key each time would lose the seat on every reconnect.
  if (memoId) return memoId;
  let id = read(CLIENT_KEY);
  if (!id) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    write(CLIENT_KEY, id);
  }
  memoId = id;
  return id;
}
let memoId: string | null = null;

export const savedName = () => read(NAME_KEY) ?? '';
export const saveName = (name: string) => write(NAME_KEY, name);

/**
 * The address bar holds the room: #ABCD to play, #ABCD/watch to spectate, and
 * #ABCD/seat/<key> to take over a seat that was being played in another browser.
 */
export function hashTarget(): { code: string; watch: boolean; key?: string } | null {
  const match = /^#([A-Za-z]{4})(?:(\/watch)|\/seat\/([0-9a-f]{16,64}))?$/.exec(location.hash);
  if (!match) return null;
  return { code: match[1].toUpperCase(), watch: Boolean(match[2]), ...(match[3] ? { key: match[3] } : {}) };
}

export interface Connection {
  room: RoomView | null;
  /** When the current step runs out of time, on this device's clock. Null when untimed. */
  deadline: number | null;
  /** Public games waiting for players, for the home screen. */
  games: OpenGame[];
  connected: boolean;
  error: string | null;
  clearError(): void;
  send(message: ClientMessage): void;
  /** Throw the connection away and fetch everything afresh. For the "Sync now" button. */
  resync(): void;
  /** A one-time link that moves your seat to another browser, once asked for with a seatKey message. */
  seatLink: string | null;
  /** The server is now serving a newer version of the game than this page is running. */
  updateReady: boolean;
}

/** How often to ask the server whether it is still there. */
const PING_EVERY_MS = 3_000;
/** How long the server may take to answer before the connection is given up for dead. */
const REPLY_LIMIT_MS = 5_000;
/** The same, when the page has just come back to the front and a quick answer matters. */
const WAKE_REPLY_LIMIT_MS = 3_000;
/** How long a new connection may take to open. */
const OPEN_LIMIT_MS = 8_000;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 5_000;

export function useConnection(): Connection {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [games, setGames] = useState<OpenGame[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seatLink, setSeatLink] = useState<string | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const inRoomRef = useRef(false);
  /** The newest room this device holds, sent with each ping so the server can spot a gap. */
  const revRef = useRef<number | undefined>(undefined);
  /** Set by the effect below: check the connection right now. */
  const checkRef = useRef<(limit?: number) => void>(() => {});
  const resyncRef = useRef<() => void>(() => {});

  const send = useCallback((message: ClientMessage) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
      // A phone can hold a connection that looks open but goes nowhere. Every move is followed
      // by a ping, so a move that vanished is noticed within seconds instead of never.
      checkRef.current();
    } else {
      setError('Not connected to the game server. Reconnecting…');
      checkRef.current();
    }
  }, []);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    /** If nothing at all has arrived from the server by this time, the connection is dead. */
    let replyBy = Infinity;
    let lastPing = 0;
    /** A rejoin is under way after the server said this connection had no seat. */
    let rejoining = false;
    /** The version of the game the server was serving when this page first heard from it. */
    let firstBuild: string | undefined;

    const forget = () => {
      inRoomRef.current = false;
      revRef.current = undefined;
      rejoining = false;
      setRoom(null);
      setSeatLink(null);
      history.replaceState(null, '', location.pathname);
    };

    /** Take the seat (or the watching place) named in the address bar. */
    const rejoin = (socket: WebSocket) => {
      const target = hashTarget();
      if (!target) return false;
      if (target.watch) socket.send(JSON.stringify({ t: 'watch', code: target.code } satisfies ClientMessage));
      else if (target.key) {
        const claim: ClientMessage = { t: 'claim', code: target.code, key: target.key, clientId: clientId() };
        socket.send(JSON.stringify(claim));
      } else if (savedName()) {
        const join: ClientMessage = { t: 'join', code: target.code, name: savedName(), clientId: clientId() };
        socket.send(JSON.stringify(join));
      } else return false;
      return true;
    };

    const ping = (socket: WebSocket, limit: number) => {
      lastPing = Date.now();
      replyBy = Math.min(replyBy, lastPing + limit);
      socket.send(JSON.stringify({ t: 'ping', rev: revRef.current } satisfies ClientMessage));
    };

    const open = () => {
      clearTimeout(retry);
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${scheme}://${location.host}/ws`);
      socketRef.current = socket;
      replyBy = Date.now() + OPEN_LIMIT_MS;

      socket.onopen = () => {
        if (socketRef.current !== socket) return;
        attempts = 0;
        replyBy = Infinity;
        setConnected(true);
        // Coming back (refresh, phone woke up, signal returned, server restarted): rejoin from the address bar.
        rejoin(socket);
        ping(socket, REPLY_LIMIT_MS);
      };

      socket.onmessage = (event) => {
        if (socketRef.current !== socket) return;
        replyBy = Infinity;
        const message = JSON.parse(event.data as string) as ServerMessage;
        if (message.t === 'room') {
          inRoomRef.current = true;
          rejoining = false;
          revRef.current = message.room.rev;
          setRoom(message.room);
          // A seat taken over from another browser comes with its name; keep it for the next visit.
          const mine = message.room.you === null ? undefined : message.room.members[message.room.you];
          if (mine && !savedName()) saveName(mine.name);
          // The server sends time remaining, not a clock time, so the two clocks need not agree.
          const { timeLeftMs, paused, clockHeld } = message.room;
          setDeadline(timeLeftMs === null || paused || clockHeld ? null : Date.now() + timeLeftMs);
          const suffix = message.room.you === null ? '/watch' : '';
          const hash = `#${message.room.code}${suffix}`;
          if (location.hash !== hash) history.replaceState(null, '', hash);
        } else if (message.t === 'games') {
          setGames(message.games);
        } else if (message.t === 'seatKey') {
          if (revRef.current !== undefined) setSeatLink(`${location.origin}/#${hashTarget()?.code ?? ''}/seat/${message.key}`);
        } else if (message.t === 'pong') {
          if (message.build) {
            firstBuild ??= message.build;
            if (message.build !== firstBuild) setUpdateReady(true);
          }
          // This device shows a game the server does not have it in: take the seat again.
          if (!message.inRoom && inRoomRef.current && !rejoining) {
            rejoining = true;
            if (!rejoin(socket)) forget();
          }
        } else if (message.t === 'left') {
          forget();
        } else if (message.t === 'error') {
          setError(message.message);
          // A room we tried to rejoin has gone, or will not have us back: forget it.
          const stale = hashTarget()?.key !== undefined || /no game with that code/i.test(message.message);
          if (rejoining || (!inRoomRef.current && stale)) forget();
        }
      };

      socket.onclose = () => {
        if (socketRef.current !== socket) return;
        setConnected(false);
        replyBy = Infinity;
        if (closed) return;
        const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** attempts);
        attempts += 1;
        retry = setTimeout(open, wait);
      };
    };

    /** Abandon the current connection without waiting for it to notice, and start another. */
    const reconnect = () => {
      if (closed) return;
      const old = socketRef.current;
      if (old) {
        socketRef.current = null;
        old.onopen = old.onmessage = old.onclose = null;
        try {
          old.close();
        } catch {
          // already gone
        }
      }
      setConnected(false);
      open();
    };

    const check = (limit = REPLY_LIMIT_MS) => {
      if (closed) return;
      const socket = socketRef.current;
      if (!socket || socket.readyState === WebSocket.CLOSING || socket.readyState === WebSocket.CLOSED) reconnect();
      else if (socket.readyState === WebSocket.OPEN) ping(socket, limit);
    };
    checkRef.current = check;
    resyncRef.current = () => {
      // Forget what we hold so the server sends the whole room again.
      revRef.current = undefined;
      attempts = 0;
      reconnect();
    };

    // The watchdog: ping on a schedule, and give up on a connection that has gone quiet.
    const watchdog = setInterval(() => {
      const now = Date.now();
      if (now > replyBy) reconnect();
      else if (socketRef.current?.readyState === WebSocket.OPEN && now - lastPing >= PING_EVERY_MS) ping(socketRef.current, REPLY_LIMIT_MS);
    }, 1_000);

    // A phone that slept, changed network or came back to this page checks at once.
    const wake = () => {
      if (document.visibilityState === 'visible') check(WAKE_REPLY_LIMIT_MS);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);

    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      clearInterval(watchdog);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      const socket = socketRef.current;
      socketRef.current = null;
      socket?.close();
    };
  }, []);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  const resync = useCallback(() => resyncRef.current(), []);
  return { room, deadline, games, connected, error, clearError: () => setError(null), send, resync, seatLink, updateReady };
}
