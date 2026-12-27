import { useMemo } from 'react';
import {
  AUTO_ROLL_SECONDS,
  BOT_LEVELS,
  MAP_PRESETS,
  MAP_STYLES,
  mapHexCount,
  type MapStyle,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PIECE_LIMITS,
  SETUP_SECONDS_CHOICES,
  TURN_SECONDS_CHOICES,
  defaultConfig,
  generateBoard,
  mapRowsFor,
  vertexPosition,
  recommendedMap,
  type BotLevel,
  type ClientMessage,
  type MapPreset,
  type RoomOptions,
  type RoomView,
} from '@hexsettle/engine';
import { Chat, useUnreadChat } from './Chat';
import { sfx } from './sound';
import { MAP_STYLE_HELP, MAP_STYLE_NAMES, PLAYER_COLORS, TERRAIN_COLORS } from './theme';

const MAP_NAMES: Record<MapPreset, string> = {
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
  huge: 'Huge',
  giant: 'Giant',
};


/** A small picture of a map type at the chosen size. The terrain is an example, not the map the game will deal. */
function MapThumb({ preset, style }: { preset: MapPreset; style: MapStyle }) {
  const { hexes, box } = useMemo(() => {
    const board = generateBoard(mapRowsFor(preset, style), 'balanced', { rng: 7 }, style);
    const points = board.vertices.map((v) => vertexPosition(v, 10));
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return {
      hexes: board.hexes.map((hex) => ({ id: hex.id, fill: TERRAIN_COLORS[hex.terrain], points: hex.vertices.map((v) => `${points[v].x},${points[v].y}`).join(' ') })),
      box: `${Math.min(...xs) - 2} ${Math.min(...ys) - 2} ${Math.max(...xs) - Math.min(...xs) + 4} ${Math.max(...ys) - Math.min(...ys) + 4}`,
    };
  }, [preset, style]);
  return (
    <svg className="map-thumb" viewBox={box} aria-hidden="true">
      {hexes.map((hex) => (
        <polygon key={hex.id} points={hex.points} fill={hex.fill} />
      ))}
    </svg>
  );
}

export function Lobby({ room, send }: { room: RoomView; send: (message: ClientMessage) => void }) {
  const isHost = room.you === room.host;
  const o = room.options;
  const count = room.members.length;
  const set = (options: Partial<RoomOptions>) => send({ t: 'options', options });
  const link = `${location.origin}/#${room.code}`;
  const auto = recommendedMap(Math.max(count, MIN_PLAYERS));
  useUnreadChat(room, true, sfx.chat);
  const autoBuild = count >= MIN_PLAYERS && defaultConfig(count).specialBuildPhase;

  return (
    <main className="lobby">
      <div className="card lobby-card">
        <header className="lobby-head">
          <div>
            <div className="muted small">Game code</div>
            <div className="room-code">{room.code}</div>
          </div>
          <div className="lobby-link">
            <div className="muted small">Others can join at</div>
            <code>{link}</code>
          </div>
        </header>

        <section>
          <h2>
            Players <span className="muted">{count} of {o.maxPlayers}</span>
          </h2>
          <ul className="member-list">
            {room.members.map((m) => (
              <li key={m.seat}>
                <span className="swatch" style={{ background: PLAYER_COLORS[m.seat].fill }} />
                <span className="member-name">{m.name}</span>
                {m.seat === room.you && <span className="tag">you</span>}
                {m.seat === room.host && <span className="tag">host</span>}
                {!m.connected && <span className="tag tag-warn">away</span>}
                {m.bot && !isHost && <span className="tag">{m.level} bot</span>}
                {m.bot && isHost && (
                  <select
                    className="bot-level"
                    value={m.level}
                    aria-label={`How well ${m.name} plays`}
                    onChange={(e) => send({ t: 'setBotLevel', seat: m.seat, level: e.target.value as BotLevel })}
                  >
                    {BOT_LEVELS.map((level) => (
                      <option key={level} value={level}>
                        {level} bot
                      </option>
                    ))}
                  </select>
                )}
                {isHost && m.seat !== room.you && (
                  <button
                    className="btn btn-round btn-mini member-remove"
                    onClick={() => send(m.bot ? { t: 'removeBot', seat: m.seat } : { t: 'kick', seat: m.seat })}
                    aria-label={`Remove ${m.name}`}
                    title={m.bot ? 'Remove this bot' : 'Remove this player'}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
            {isHost && count < o.maxPlayers && (
              <li className="member-add">
                <button className="btn btn-wide" onClick={() => send({ t: 'addBot' })}>
                  + Add a bot
                </button>
              </li>
            )}
          </ul>
          <p className="muted small">Seats and colors are shuffled when the game starts.</p>
        </section>

        <section>
          <h2>Chat</h2>
          <Chat room={room} send={send} />
        </section>

        <section>
          <h2>Options</h2>
          <fieldset className="options" disabled={!isHost}>
            <label className="field">
              <span>Map size</span>
              <select value={o.map} onChange={(e) => set({ map: e.target.value as RoomOptions['map'] })}>
                <option value="auto">
                  Auto ({MAP_NAMES[auto]}, {mapHexCount(auto, o.mapStyle)} hexes)
                </option>
                {(Object.keys(MAP_PRESETS) as MapPreset[]).map((preset) => (
                  <option key={preset} value={preset}>
                    {MAP_NAMES[preset]} ({mapHexCount(preset, o.mapStyle)} hexes)
                  </option>
                ))}
              </select>
            </label>
            <div className="field map-types" role="radiogroup" aria-label="Map type">
              <span>Map type</span>
              <div className="map-type-list">
                {MAP_STYLES.map((style) => (
                  <button
                    key={style}
                    type="button"
                    role="radio"
                    aria-checked={o.mapStyle === style}
                    className={o.mapStyle === style ? 'map-type on' : 'map-type'}
                    title={MAP_STYLE_HELP[style]}
                    onClick={() => set({ mapStyle: style })}
                  >
                    <MapThumb preset={o.map === 'auto' ? auto : o.map} style={style} />
                    <b>{MAP_STYLE_NAMES[style]}</b>
                    <small>{MAP_STYLE_HELP[style]}</small>
                  </button>
                ))}
              </div>
            </div>
            <label className="field">
              <span>Most players</span>
              <select value={o.maxPlayers} onChange={(e) => set({ maxPlayers: Number(e.target.value) })}>
                {Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => i + MIN_PLAYERS)
                  .filter((n) => n >= count)
                  .map((n) => (
                    <option key={n} value={n}>
                      {n} players{n === MAX_PLAYERS ? ' (no limit)' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span>Points to win</span>
              <input
                type="number"
                min={5}
                max={20}
                value={o.victoryPoints}
                onChange={(e) => set({ victoryPoints: Number(e.target.value) })}
              />
            </label>
            {(
              [
                ['roads', 'Roads per player'],
                ['settlements', 'Settlements per player'],
                ['cities', 'Cities per player'],
              ] as const
            ).map(([piece, label]) => (
              <label className="field" key={piece}>
                <span>{label}</span>
                <input
                  type="number"
                  min={PIECE_LIMITS[piece][0]}
                  max={PIECE_LIMITS[piece][1]}
                  value={o[piece]}
                  onChange={(e) => set({ [piece]: Number(e.target.value) })}
                />
              </label>
            ))}
            <label className="field">
              <span>Number tokens</span>
              <select
                value={o.numberPlacement}
                onChange={(e) => set({ numberPlacement: e.target.value as RoomOptions['numberPlacement'] })}
              >
                <option value="balanced">Balanced (6s and 8s kept apart)</option>
                <option value="random">Fully random</option>
              </select>
            </label>
            <label className="field">
              <span>Discard on a 7 when holding more than</span>
              <input
                type="number"
                min={5}
                max={15}
                value={o.discardLimit}
                onChange={(e) => set({ discardLimit: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>Dice</span>
              <select value={o.dice} onChange={(e) => set({ dice: e.target.value as RoomOptions['dice'] })}>
                <option value="random">Random</option>
                <option value="balanced">Balanced (each combination once per 36 rolls)</option>
              </select>
            </label>
            <label className="field">
              <span>
                Time limit per step (resets when you build or play a card, and pauses while your trade offer is open). The dice always roll by themselves after {AUTO_ROLL_SECONDS} seconds.
              </span>
              <select value={o.turnSeconds} onChange={(e) => set({ turnSeconds: Number(e.target.value) })}>
                {TURN_SECONDS_CHOICES.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds === 0 ? 'No limit' : `${seconds} seconds`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Time to place each starting settlement and road</span>
              <select value={o.setupSeconds} onChange={(e) => set({ setupSeconds: Number(e.target.value) })}>
                {SETUP_SECONDS_CHOICES.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {seconds === 0 ? 'No limit' : `${seconds} seconds`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Build between turns</span>
              <select
                value={String(o.specialBuildPhase)}
                onChange={(e) => {
                  const v = e.target.value;
                  set({ specialBuildPhase: v === 'auto' ? 'auto' : v === 'true' });
                }}
              >
                <option value="false">Off</option>
                <option value="true">On</option>
                <option value="auto">
                  Auto: on with 5 or more players ({autoBuild ? 'on' : 'off'} right now)
                </option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={o.public} onChange={(e) => set({ public: e.target.checked })} />
              <span>List this game on the home page so anyone can join</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={!o.hideBank} onChange={(e) => set({ hideBank: !e.target.checked })} />
              <span>Show how many resource and development cards the bank has left</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={o.friendlyRobber}
                onChange={(e) => set({ friendlyRobber: e.target.checked })}
              />
              <span>Friendly robber (no robbing players under 3 points, so early on most hexes are closed to it)</span>
            </label>
          </fieldset>
          {!isHost && <p className="muted small">Only the host can change these.</p>}
        </section>

        <footer className="lobby-foot">
          <button className="btn" onClick={() => send({ t: 'leave' })}>
            Leave
          </button>
          {isHost ? (
            <button className="btn btn-primary" disabled={count < MIN_PLAYERS} onClick={() => send({ t: 'start' })}>
              {count < MIN_PLAYERS ? 'Waiting for players…' : `Start with ${count} players`}
            </button>
          ) : (
            <span className="muted">Waiting for the host to start…</span>
          )}
        </footer>
      </div>
    </main>
  );
}
