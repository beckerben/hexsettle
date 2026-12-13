import { Game } from './Game';
import { Home } from './Home';
import { Lobby } from './Lobby';
import { useWakeLock } from './alerts';
import { useConnection } from './net';

export function App() {
  const conn = useConnection();
  const { room } = conn;
  // In a lobby or a game the screen stays on, so a phone does not lock and drop out between turns.
  useWakeLock(room !== null && room.status !== 'finished');

  return (
    <>
      {!room && <Home conn={conn} />}
      {room && room.status === 'lobby' && <Lobby room={room} send={conn.send} />}
      {room && room.status !== 'lobby' && <Game room={room} deadline={conn.deadline} send={conn.send} connected={conn.connected} resync={conn.resync} seatLink={conn.seatLink} />}
      <div className="toasts" aria-live="polite">
        {!conn.connected && <div className="toast">{room ? 'Connection lost. Reconnecting…' : 'Connecting to the game server…'}</div>}
        {conn.updateReady && (
          <button className="toast toast-update" onClick={() => location.reload()}>
            A new version of the game is ready. Tap to reload{room ? '; you keep your seat' : ''}.
          </button>
        )}
        {conn.error && (
          <button className="toast toast-error" onClick={conn.clearError}>
            {conn.error}
          </button>
        )}
      </div>
    </>
  );
}
