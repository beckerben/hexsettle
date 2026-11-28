import { Game } from './Game';
import { Home } from './Home';
import { Lobby } from './Lobby';
import { useConnection } from './net';

export function App() {
  const conn = useConnection();
  const { room } = conn;

  return (
    <>
      {!room && <Home conn={conn} />}
      {room && room.status === 'lobby' && <Lobby room={room} send={conn.send} />}
      {room && room.status !== 'lobby' && <Game room={room} deadline={conn.deadline} send={conn.send} />}
      <div className="toasts" aria-live="polite">
        {!conn.connected && <div className="toast">Connecting to the game server…</div>}
        {conn.error && (
          <button className="toast toast-error" onClick={conn.clearError}>
            {conn.error}
          </button>
        )}
      </div>
    </>
  );
}
