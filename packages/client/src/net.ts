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
  let id = read(CLIENT_KEY);
  if (!id) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    write(CLIENT_KEY, id);
  }
  return id;
}

export const savedName = () => read(NAME_KEY) ?? '';
export const saveName = (name: string) => write(NAME_KEY, name);

/** The address bar holds the room: #ABCD to play, #ABCD/watch to spectate. */
export function hashTarget(): { code: string; watch: boolean } | null {
  const match = /^#([A-Za-z]{4})(\/watch)?$/.exec(location.hash);
  return match ? { code: match[1].toUpperCase(), watch: Boolean(match[2]) } : null;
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
}

export function useConnection(): Connection {
  const [room, setRoom] = useState<RoomView | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [games, setGames] = useState<OpenGame[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const inRoomRef = useRef(false);

  const send = useCallback((message: ClientMessage) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    else setError('Not connected to the game server yet');
  }, []);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const open = () => {
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${scheme}://${location.host}/ws`);
      socketRef.current = socket;

      socket.onopen = () => {
        setConnected(true);
        // Coming back (refresh, phone woke up, server restarted): rejoin from the address bar.
        const target = hashTarget();
        if (!target) return;
        if (target.watch) socket.send(JSON.stringify({ t: 'watch', code: target.code } satisfies ClientMessage));
        else if (savedName()) {
          const join: ClientMessage = { t: 'join', code: target.code, name: savedName(), clientId: clientId() };
          socket.send(JSON.stringify(join));
        }
      };

      socket.onmessage = (event) => {
        const message = JSON.parse(event.data as string) as ServerMessage;
        if (message.t === 'room') {
          inRoomRef.current = true;
          setRoom(message.room);
          // The server sends time remaining, not a clock time, so the two clocks need not agree.
          const { timeLeftMs, paused } = message.room;
          setDeadline(timeLeftMs === null || paused ? null : Date.now() + timeLeftMs);
          const suffix = message.room.you === null ? '/watch' : '';
          const hash = `#${message.room.code}${suffix}`;
          if (location.hash !== hash) history.replaceState(null, '', hash);
        } else if (message.t === 'games') {
          setGames(message.games);
        } else if (message.t === 'left') {
          inRoomRef.current = false;
          setRoom(null);
          history.replaceState(null, '', location.pathname);
        } else if (message.t === 'error') {
          setError(message.message);
          // A room we tried to rejoin has gone: forget it.
          if (!inRoomRef.current && /no game with that code/i.test(message.message)) {
            history.replaceState(null, '', location.pathname);
          }
        }
      };

      socket.onclose = () => {
        setConnected(false);
        if (!closed) retry = setTimeout(open, 1000);
      };
    };

    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      socketRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  return { room, deadline, games, connected, error, clearError: () => setError(null), send };
}
