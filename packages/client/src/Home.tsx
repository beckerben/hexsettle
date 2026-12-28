import { useEffect, useState, type FormEvent } from 'react';
import { mapHexCount, MAX_NAME_LENGTH, MAX_PLAYERS, type OpenGame } from '@hexsettle/engine';
import { MAP_STYLE_NAMES } from './theme';
import { useInstall } from './install';
import { clientId, hashTarget, saveName, savedName, type Connection } from './net';
import { VERSION } from './version';

/**
 * Where to get the code this site runs. The license (AGPL) asks every site running the game to
 * offer its players the source, so a modified copy should point this at its own repository.
 */
const SOURCE_URL = import.meta.env.VITE_SOURCE_URL ?? 'https://github.com/beckerben/hexsettle';

const LIST_REFRESH_MS = 4000;

function describeGame(game: OpenGame): string {
  const o = game.options;
  const parts = [`${o.victoryPoints} points`];
  if (o.map !== 'auto') parts.push(`${mapHexCount(o.map, o.mapStyle)} hexes`);
  if (o.mapStyle !== 'classic') parts.push(`${MAP_STYLE_NAMES[o.mapStyle].toLowerCase()} map`);
  parts.push(o.turnSeconds === 0 ? 'no time limit' : `${o.turnSeconds}s turns`);
  if (o.dice === 'balanced') parts.push('balanced dice');
  return parts.join(' · ');
}

export function Home({ conn }: { conn: Connection }) {
  const [name, setName] = useState(savedName);
  const [code, setCode] = useState(() => hashTarget()?.code ?? '');
  const trimmed = name.trim();
  const codeReady = /^[A-Za-z]{4}$/.test(code);
  const ready = Boolean(trimmed) && conn.connected;
  const { install, byHand } = useInstall();

  // Keep the list of open games fresh while this screen is showing.
  const { connected, send } = conn;
  useEffect(() => {
    if (!connected) return;
    send({ t: 'list' });
    const timer = setInterval(() => send({ t: 'list' }), LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [connected, send]);

  const withName = (go: (name: string) => void) => {
    if (!trimmed) return;
    saveName(trimmed);
    go(trimmed);
  };
  const join = (event: FormEvent) => {
    event.preventDefault();
    if (codeReady) withName((n) => conn.send({ t: 'join', code, name: n, clientId: clientId() }));
  };

  return (
    <main className="home">
      <div className="card home-card">
        <h1 className="logo">
          <svg width="40" height="40" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M16 2l12 7v14l-12 7-12-7V9z" fill="#efd060" stroke="#17567e" strokeWidth="2" />
          </svg>
          HexSettle
        </h1>
        <p className="muted">Settle, build and trade with 2 to {MAX_PLAYERS} players.</p>

        <label className="field">
          <span>Your name</span>
          <input
            value={name}
            maxLength={MAX_NAME_LENGTH}
            // Focus the name box on a computer only: on a phone it would pop the keyboard up over the page.
            autoFocus={!trimmed && window.matchMedia('(pointer: fine)').matches}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
          />
        </label>

        <div className="home-buttons">
          <button
            className="btn btn-primary"
            disabled={!ready}
            title="Join an open game, or start one that others can find"
            onClick={() => withName((n) => conn.send({ t: 'quickPlay', name: n, clientId: clientId() }))}
          >
            Quick play
          </button>
          <button
            className="btn"
            disabled={!ready}
            title="Start a private game and invite people with its code"
            onClick={() => withName((n) => conn.send({ t: 'create', name: n, clientId: clientId() }))}
          >
            Create a game
          </button>
        </div>

        <div className="divider">or join with a code</div>

        <form className="join-row" onSubmit={join}>
          <input
            className="code-input"
            value={code}
            maxLength={4}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
            placeholder="CODE"
            aria-label="Game code"
          />
          <button className="btn btn-primary" disabled={!ready || !codeReady}>
            Join
          </button>
          <button
            type="button"
            className="btn"
            disabled={!codeReady || !conn.connected}
            onClick={() => conn.send({ t: 'watch', code })}
          >
            Watch
          </button>
        </form>

        <div className="divider">open games</div>

        {conn.games.length === 0 ? (
          <p className="muted small open-empty">Nobody is waiting for players right now. Quick play starts a game others can find.</p>
        ) : (
          <ul className="open-games">
            {conn.games.map((game) => (
              <li key={game.code}>
                <div>
                  <div className="member-name">{game.host}'s game</div>
                  <div className="muted small">
                    {game.players} of {game.maxPlayers} players · {describeGame(game)}
                  </div>
                </div>
                <button
                  className="btn btn-primary btn-small"
                  disabled={!ready}
                  onClick={() => withName((n) => conn.send({ t: 'join', code: game.code, name: n, clientId: clientId() }))}
                >
                  Join
                </button>
              </li>
            ))}
          </ul>
        )}
        {install && (
          <button className="btn btn-small home-install" title="Put HexSettle on your home screen and open it like an app" onClick={install}>
            Install as an app
          </button>
        )}
        {byHand && (
          <p className="muted small home-install-hint">To install as an app: tap Share, then “Add to Home Screen”.</p>
        )}
        <p className="home-foot muted small">
          <a href="/policy.html">Privacy and terms</a>
          {' · '}
          <a href={SOURCE_URL} target="_blank" rel="noreferrer">
            Source code
          </a>
          {` · Version ${VERSION}`}
        </p>
      </div>
    </main>
  );
}
