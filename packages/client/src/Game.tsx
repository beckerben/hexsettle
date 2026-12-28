import { useEffect, useRef, useState } from 'react';
import {
  AUTO_ROLL_SECONDS,
  COSTS,
  RESOURCES,
  bagTotal,
  bankRatio,
  longestRoadLength,
  emptyBag,
  type Action,
  type ClientMessage,
  type DevCard,
  type GameView,
  type Resource,
  type ResourceBag,
  type RoomView,
} from '@hexsettle/engine';
import { Board, type Spots } from './Board';
import { ResourceIcon } from './icons';
import { MAP_STYLE_NAMES, PLAYER_COLORS, RESOURCE_COLORS, RESOURCE_LABELS } from './theme';
import { actingSeat, sfx, useGameSounds, useMute } from './sound';
import { OfferDialog, TradePanel } from './Trade';
import { Chat, useUnreadChat } from './Chat';
import { Results } from './Results';
import { useAlertsSetting, useTurnAlerts } from './alerts';
import { Modal } from './ui';
import { VERSION } from './version';

type Mode = 'road' | 'settlement' | 'city' | null;
type RobberMove = Extract<Action, { type: 'moveRobber' }>;
type Dialog =
  | null
  | { kind: 'bank' }
  | { kind: 'offer'; giving?: Resource }
  | { kind: 'monopoly' }
  | { kind: 'plenty' }
  | { kind: 'victim'; options: RobberMove[] };

const DEV_NAMES: Record<DevCard, string> = {
  knight: 'Knight',
  victoryPoint: 'Victory point',
  roadBuilding: 'Road building',
  yearOfPlenty: 'Year of plenty',
  monopoly: 'Monopoly',
};

const DEV_HELP: Record<DevCard, string> = {
  knight: 'Move the robber and steal a card',
  victoryPoint: 'Worth 1 point, kept secret until you win',
  roadBuilding: 'Build 2 roads for free',
  yearOfPlenty: 'Take any 2 resources from the bank',
  monopoly: 'Take every card of one resource from all players',
};

function statusText(room: RoomView): string {
  const game = room.game!;
  if (room.paused && game.phase !== 'gameOver') return 'Game paused';
  const you = room.you;
  const name = (seat: number) => room.members[seat]?.name ?? `Player ${seat + 1}`;
  const mine = game.currentPlayer === you;
  const who = name(game.currentPlayer);
  switch (game.phase) {
    case 'gameOver':
      return game.winner === you ? 'You won the game!' : `${name(game.winner!)} won the game`;
    case 'setup': {
      const step = game.setup!.step;
      if (mine) return step === 'settlement' ? 'Place a starting settlement' : 'Now place a road next to it, or tap the settlement to move it';
      return `${who} is placing a starting ${step}`;
    }
    case 'roll':
      return mine ? 'Your turn: roll the dice' : `Waiting for ${who} to roll`;
    case 'discard': {
      const owed = you === null ? undefined : game.pendingDiscards[you];
      if (owed) return `A 7 was rolled: discard ${owed} cards`;
      const waiting = Object.keys(game.pendingDiscards).map((seat) => name(Number(seat)));
      return `Waiting for ${waiting.join(', ')} to discard`;
    }
    case 'robber': {
      if (!mine) return `${who} is moving the robber`;
      const open = new Set(room.legal.flatMap((a) => (a.type === 'moveRobber' ? [a.hex] : []))).size;
      return open < game.board.hexes.length - 1 ? 'Move the robber: tap a highlighted hex' : 'Move the robber: tap any other hex';
    }
    case 'main':
      if (!mine) return `${who} is taking a turn`;
      if (game.freeRoads > 0) return `Place ${game.freeRoads} free road${game.freeRoads > 1 ? 's' : ''}`;
      return 'Your turn: build, trade, or end your turn';
    case 'specialBuild': {
      const builder = game.specialBuildQueue[0];
      return builder === you ? 'Build phase: build if you like, then pass' : `${name(builder)} may build before the next turn`;
    }
  }
}

function Cost({ cost }: { cost: Partial<ResourceBag> }) {
  return (
    <span className="cost">
      {RESOURCES.flatMap((r) =>
        Array.from({ length: cost[r] ?? 0 }, (_, i) => <ResourceIcon key={`${r}${i}`} resource={r} size={14} />),
      )}
    </span>
  );
}

const COST_ROWS: { label: string; cost: Partial<ResourceBag> }[] = [
  { label: 'Road', cost: COSTS.road },
  { label: 'Settlement', cost: COSTS.settlement },
  { label: 'City', cost: COSTS.city },
  { label: 'Dev card', cost: COSTS.devCard },
];

/** What each thing costs, on show all game long. With a hand, what it can pay for is marked. */
function CostLegend({ hand, left }: { hand?: ResourceBag; left?: Record<string, number> }) {
  return (
    <div className="costs" aria-label="Building costs">
      <span className="muted small">Costs</span>
      <ul>
        {COST_ROWS.map(({ label, cost }) => {
          const pieces = left?.[label];
          const afford = hand !== undefined && pieces !== 0 && RESOURCES.every((r) => hand[r] >= (cost[r] ?? 0));
          return (
            <li key={label} className={afford ? 'afford' : undefined} title={afford ? 'You have the cards for this' : undefined}>
              <span>
                {label}
                {pieces !== undefined && <i className={pieces === 0 ? 'left out' : 'left'}>{pieces} left</i>}
              </span>
              <span className="cost">
                {RESOURCES.flatMap((r) =>
                  Array.from({ length: cost[r] ?? 0 }, (_, i) => (
                    <span key={`${r}${i}`} className="cost-chip" style={{ background: RESOURCE_COLORS[r] }} title={RESOURCE_LABELS[r]}>
                      <ResourceIcon resource={r} size={15} />
                    </span>
                  )),
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ResourceButtons({
  options,
  selected,
  onPick,
  caption,
}: {
  options: readonly Resource[];
  selected?: Resource | null;
  onPick(resource: Resource): void;
  caption?(resource: Resource): string;
}) {
  return (
    <div className="resource-buttons">
      {RESOURCES.map((r) => (
        <button
          key={r}
          className={selected === r ? 'resource-button selected' : 'resource-button'}
          style={{ background: RESOURCE_COLORS[r] }}
          disabled={!options.includes(r)}
          onClick={() => onPick(r)}
        >
          <ResourceIcon resource={r} size={28} />
          <span>{caption ? caption(r) : RESOURCE_LABELS[r]}</span>
        </button>
      ))}
    </div>
  );
}

function BankDialog({ game, you, legal, act, onClose }: DialogProps) {
  const trades = legal.filter((a): a is Extract<Action, { type: 'bankTrade' }> => a.type === 'bankTrade');
  const gives = [...new Set(trades.map((t) => t.give))];
  const [give, setGive] = useState<Resource | null>(gives.length === 1 ? gives[0] : null);
  const wants = trades.filter((t) => t.give === give).map((t) => t.want);
  return (
    <Modal title="Trade with the bank" onClose={onClose}>
      <p className="muted small">
        The bank takes 4 of one resource for 1 of another. A settlement on a 3:1 port makes that 3, and one on a
        resource port makes it 2 for that resource. Your current rates are shown below.
      </p>
      <p className="muted small">You give</p>
      <ResourceButtons
        options={gives}
        selected={give}
        onPick={setGive}
        caption={(r) => `${bankRatio(game, you, r)} ${RESOURCE_LABELS[r]} (have ${game.players[you].resources![r]})`}
      />
      <p className="muted small">You get one</p>
      <ResourceButtons
        options={wants}
        onPick={(want) => {
          act({ type: 'bankTrade', player: you, give: give!, want });
          onClose();
        }}
      />
    </Modal>
  );
}

function PlentyDialog({ you, legal, act, onClose }: DialogProps) {
  const combos = legal.filter((a): a is Extract<Action, { type: 'playYearOfPlenty' }> => a.type === 'playYearOfPlenty');
  const [first, setFirst] = useState<Resource | null>(null);
  const pairsWith = (a: Resource, b: Resource) =>
    combos.some((c) => (c.resources[0] === a && c.resources[1] === b) || (c.resources[0] === b && c.resources[1] === a));
  const options = RESOURCES.filter((r) => (first ? pairsWith(first, r) : combos.some((c) => c.resources.includes(r))));
  return (
    <Modal title="Year of plenty" onClose={onClose}>
      <p className="muted small">{first ? `${RESOURCE_LABELS[first]} and…` : 'Pick two resources from the bank'}</p>
      <ResourceButtons
        options={options}
        onPick={(r) => {
          if (!first) return setFirst(r);
          act({ type: 'playYearOfPlenty', player: you, resources: [first, r] });
          onClose();
        }}
      />
    </Modal>
  );
}

function DiscardDialog({ game, you, act }: Pick<DialogProps, 'game' | 'you' | 'act'>) {
  const owed = game.pendingDiscards[you];
  const hand = game.players[you].resources!;
  const [picked, setPicked] = useState<ResourceBag>(emptyBag);
  const total = bagTotal(picked);
  const change = (r: Resource, by: number) => setPicked((p) => ({ ...p, [r]: p[r] + by }));
  return (
    <Modal title={`Discard ${owed} cards`}>
      <p className="muted small">A 7 was rolled and you hold more than {game.config.discardLimit} cards.</p>
      <div className="discard-rows">
        {RESOURCES.filter((r) => hand[r] > 0).map((r) => (
          <div key={r} className="discard-row">
            <span className="chip" style={{ background: RESOURCE_COLORS[r] }}>
              <ResourceIcon resource={r} size={18} /> {RESOURCE_LABELS[r]} <b>{hand[r]}</b>
            </span>
            <button className="btn btn-round" disabled={picked[r] === 0} onClick={() => change(r, -1)} aria-label={`Keep one more ${r}`}>
              −
            </button>
            <b className="discard-count">{picked[r]}</b>
            <button
              className="btn btn-round"
              disabled={picked[r] >= hand[r] || total >= owed}
              onClick={() => change(r, 1)}
              aria-label={`Discard one more ${r}`}
            >
              +
            </button>
          </div>
        ))}
      </div>
      <button
        className="btn btn-primary btn-wide"
        disabled={total !== owed}
        onClick={() => act({ type: 'discard', player: you, resources: picked })}
      >
        Discard {total} of {owed}
      </button>
    </Modal>
  );
}

interface DialogProps {
  game: GameView;
  you: number;
  legal: Action[];
  act(action: Action): void;
  onClose(): void;
}

const DIE_PIPS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
};

function Die({ value }: { value: number }) {
  return (
    <svg width={30} height={30} viewBox="-15 -15 30 30" aria-hidden="true">
      <rect x={-13} y={-13} width={26} height={26} rx={6} fill="#fff" stroke="#26221b" strokeWidth={1.6} />
      {DIE_PIPS[value].map(([x, y], i) => (
        <circle key={i} cx={x * 7} cy={y * 7} r={2.7} fill="#26221b" />
      ))}
    </svg>
  );
}

/** `rolling`: counting down to the automatic roll, which happens every turn and is nothing to hurry over. */
function Countdown({ deadline, mine, rolling }: { deadline: number | null; mine: boolean; rolling: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [deadline]);
  const left = deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000));
  // Tick through your own last five seconds.
  useEffect(() => {
    if (mine && !rolling && left !== null && left > 0 && left <= 5) sfx.tick();
  }, [left, mine, rolling]);
  if (left === null) return null;
  const classes = ['clock', left <= 10 && !rolling ? 'low' : '', mine ? 'mine' : ''].join(' ');
  return (
    <span
      className={classes}
      title={rolling ? 'The dice roll by themselves when this runs out.' : 'Time left for this step. When it runs out the game moves on by itself.'}
    >
      {left}s
    </span>
  );
}

function Dice({ dice, rollKey }: { dice: [number, number] | null; rollKey: string }) {
  if (!dice) return null;
  return (
    <span className="dice" key={rollKey} aria-label={`Rolled ${dice[0] + dice[1]}`}>
      <Die value={dice[0]} />
      <Die value={dice[1]} />
      <b>{dice[0] + dice[1]}</b>
    </span>
  );
}

type Send = (message: ClientMessage) => void;

/** Someone has asked for a pause: shown over the top of the board until it is answered or lapses. */
function PauseRequest({ room, send }: { room: RoomView; send: Send }) {
  const request = room.pauseRequest;
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!request || request.id === dismissed) return null;
  const name = room.members[request.seat]?.name ?? 'A player';
  const mine = request.seat === room.you;
  return (
    <div className="pause-ask card" role="status">
      {mine ? (
        <span>You asked to pause. It happens when one other player agrees.</span>
      ) : room.you === null ? (
        <span>{name} asks to pause the game.</span>
      ) : (
        <>
          <span>
            <b>{name}</b> asks to pause the game.
          </span>
          <button className="btn btn-primary btn-small" onClick={() => send({ t: 'pauseAgree' })}>
            Pause
          </button>
          <button className="btn btn-small" onClick={() => setDismissed(request.id)}>
            Not now
          </button>
        </>
      )}
    </div>
  );
}

function Players({ room, send }: { room: RoomView; send: Send }) {
  const game = room.game!;
  const seated = room.you !== null;
  const playing = game.phase !== 'gameOver';
  const isHost = room.you === room.host;
  /** The player whose "…" is open. */
  const [open, setOpen] = useState<number | null>(null);
  /** The player the host is being asked about removing. */
  const [removing, setRemoving] = useState<number | null>(null);
  const acting =
    game.phase === 'specialBuild'
      ? game.specialBuildQueue[0]
      : game.phase === 'gameOver'
        ? null
        : game.currentPlayer;
  return (
    <>
      <ul className="players">
        {game.players.map((p) => {
          const member = room.members[p.id];
          const color = PLAYER_COLORS[p.id];
          const name = member?.name ?? `Player ${p.id + 1}`;
          const other = seated && playing && p.id !== room.you;
          const person = other && member && !member.bot;
          const none = [p.roadsLeft === 0 && 'roads', p.settlementsLeft === 0 && 'settlements', p.citiesLeft === 0 && 'cities'].filter(Boolean);
          return (
            <li key={p.id} className={p.id === acting ? 'player active' : 'player'} style={{ borderLeftColor: color.fill }}>
              <div className="player-top">
                <span className="swatch" style={{ background: color.fill }} />
                <span className="member-name">{name}</span>
                {p.id === room.you && <span className="tag">you</span>}
                {p.id === room.host && (
                  <span className="tag" title="The host can pause and resume the game">
                    host
                  </span>
                )}
                {member?.bot && <span className="tag">{member.standIn ? 'bot filling in' : 'bot'}</span>}
                {member && !member.connected && <span className="tag tag-warn">away</span>}
                <span className="points" title="Victory points">
                  {p.totalPoints ?? p.publicPoints}
                </span>
                <button
                  className="player-more"
                  aria-expanded={open === p.id}
                  aria-label={`More about ${name}`}
                  title="Pieces left to build, and options"
                  onClick={() => setOpen((o) => (o === p.id ? null : p.id))}
                >
                  …
                </button>
              </div>
              <div className="player-stats">
                <span title="Resource cards in hand">Cards {p.resourceCount}</span>
                <span title="Development cards in hand">Dev {p.devCardCount}</span>
                <span title="Knights played. Three or more, and the most, earns the largest army (2 points).">
                  Knights {p.knightsPlayed}
                </span>
                <span title="Longest unbroken road. Five or more, and the longest, earns the longest road (2 points).">
                  Road {longestRoadLength(game, p.id)}
                </span>
                {game.longestRoad.owner === p.id && (
                  <span className="badge" title="Holds the longest road: 2 points">
                    Longest road ({game.longestRoad.length})
                  </span>
                )}
                {game.largestArmy.owner === p.id && (
                  <span className="badge" title="Holds the largest army: 2 points">
                    Largest army ({game.largestArmy.size})
                  </span>
                )}
                {none.length > 0 && <span className="out">No {none.join(' or ')} left</span>}
                {room.autoDecline.includes(p.id) && <span title="Their trade offers are turned down for you without asking">Auto-declining</span>}
              </div>
              {person && member.takeover && (
                <div className="player-manage">
                  <button
                    className="btn btn-small"
                    title="A bot plays this seat until they come back"
                    onClick={() => send({ t: 'botTakeover', seat: p.id })}
                  >
                    Let a bot play
                  </button>
                </div>
              )}
              {open === p.id && (
                <div className="player-extra">
                  <div className="player-stats" title="Pieces this player can still build">
                    <span>Left to build:</span>
                    <span className={p.roadsLeft === 0 ? 'out' : undefined}>{p.roadsLeft} roads</span>
                    <span className={p.settlementsLeft === 0 ? 'out' : undefined}>{p.settlementsLeft} settlements</span>
                    <span className={p.citiesLeft === 0 ? 'out' : undefined}>{p.citiesLeft} cities</span>
                  </div>
                  {other && (
                    <label className="player-decline" title="Their trade offers are turned down for you without asking. You can still make them a counter-offer.">
                      <input
                        type="checkbox"
                        checked={room.autoDecline.includes(p.id)}
                        onChange={(e) => send({ t: 'autoDecline', seat: p.id, on: e.target.checked })}
                      />
                      Auto-decline their trades
                    </label>
                  )}
                  {person && isHost && (
                    <div className="player-manage">
                      <button className="btn btn-small" onClick={() => setRemoving(p.id)}>
                        Remove from game…
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {removing !== null && (
        <Modal title={`Remove ${room.members[removing]?.name ?? 'this player'}?`} onClose={() => setRemoving(null)}>
          <p>A bot plays on in their seat, and they cannot come back to this game.</p>
          <button
            className="btn btn-danger btn-wide"
            onClick={() => {
              send({ t: 'botTakeover', seat: removing, forGood: true });
              setRemoving(null);
              setOpen(null);
            }}
          >
            Remove from game
          </button>
        </Modal>
      )}
    </>
  );
}

/**
 * Phones: everyone at a glance above the board, so the Players tab is only needed for detail.
 * Each chip is a player's color, name, points and hand size; the one to move is ringed.
 */
function PlayerStrip({ room, onOpen }: { room: RoomView; onOpen(): void }) {
  const game = room.game!;
  const acting = actingSeat(room);
  const discarding = game.phase === 'discard' ? Object.keys(game.pendingDiscards).map(Number) : [];
  const count = game.players.length;
  // One row up to five players, two rows beyond that.
  const perRow = count <= 5 ? count : Math.ceil(count / 2);
  return (
    <button className="strip" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }} onClick={onOpen} aria-label="Players. Tap for details.">
      {game.players.map((p) => {
        const member = room.members[p.id];
        const color = PLAYER_COLORS[p.id];
        const active = p.id === acting || discarding.includes(p.id);
        const classes = ['strip-chip', active ? 'active' : '', member && !member.connected ? 'away' : ''].join(' ');
        return (
          <span key={p.id} className={classes} style={{ background: color.fill, color: color.ink }}>
            <span className="strip-name">
              {p.id === room.you ? 'You' : (member?.name ?? `P${p.id + 1}`)}
              {member?.bot && <i> bot</i>}
            </span>
            <span className="strip-stats">
              <b title="Victory points">★{p.totalPoints ?? p.publicPoints}</b>
              <span title="Resource cards in hand">▮{p.resourceCount}</span>
              {p.devCardCount > 0 && <span title="Development cards in hand">◆{p.devCardCount}</span>}
              {game.longestRoad.owner === p.id && <span className="strip-award" title="Longest road">Road</span>}
              {game.largestArmy.owner === p.id && <span className="strip-award" title="Largest army">Army</span>}
            </span>
          </span>
        );
      })}
    </button>
  );
}

function Log({ room }: { room: RoomView }) {
  const list = useRef<HTMLOListElement>(null);
  const lastId = room.log.at(-1)?.id;
  // Scroll the list itself, never the page, so phones are not dragged down to the log.
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lastId]);
  return (
    <ol className="log" ref={list}>
      {room.log.map((entry) => (
        <li key={entry.id} style={{ borderLeftColor: entry.player === null ? 'transparent' : PLAYER_COLORS[entry.player].fill }}>
          {entry.text}
        </li>
      ))}
    </ol>
  );
}

type Tab = 'cards' | 'players' | 'log' | 'chat' | 'menu';

// Narrow, or short: a phone held sideways is wider than 900px on the big models, but no desktop.
const NARROW_QUERY = '(max-width: 900px), (max-height: 520px)';

/** True on phone-sized screens, where the layout switches to bottom tabs. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(NARROW_QUERY);
    const update = () => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

/** The settings this game was started with. */
function GameDetails({ room }: { room: RoomView }) {
  const { config, board } = room.game!;
  const rows: [string, string][] = [
    ['Game code', room.code],
    ['HexSettle version', VERSION],
    ['Points to win', String(config.victoryPoints)],
    ['Map', `${board.hexes.length} hexes, ${MAP_STYLE_NAMES[config.mapStyle ?? 'classic'].toLowerCase()}`],
    ['Dice', config.dice === 'balanced' ? 'Balanced' : 'Random'],
    ['Number tokens', config.numberPlacement === 'balanced' ? '6s and 8s kept apart' : 'Fully random'],
    ['Time limit per step', room.options.turnSeconds === 0 ? 'None' : `${room.options.turnSeconds} seconds`],
    ['Dice roll by themselves', `After ${AUTO_ROLL_SECONDS} seconds`],
    ['Time for each starting placement', room.options.setupSeconds === 0 ? 'No limit' : `${room.options.setupSeconds} seconds`],
    ['Discard on a 7 above', `${config.discardLimit} cards`],
    ['Build between turns', config.specialBuildPhase ? 'On' : 'Off'],
    ['Friendly robber', config.friendlyRobber ? 'On' : 'Off'],
    ['Bank card counts', room.options.hideBank ? 'Hidden' : 'Shown'],
    ['Pieces per player', `${config.pieces.roads} roads, ${config.pieces.settlements} settlements, ${config.pieces.cities} cities`],
  ];
  return (
    <dl className="details">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Game({
  room,
  deadline,
  send,
  connected,
  resync,
  seatLink,
}: {
  room: RoomView;
  deadline: number | null;
  send: (message: ClientMessage) => void;
  connected: boolean;
  resync(): void;
  seatLink: string | null;
}) {
  const game = room.game!;
  const { legal, you } = room;
  const me = you === null ? null : game.players[you];
  const act = (action: Action) => send({ t: 'action', action });
  const [mode, setMode] = useState<Mode>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [muted, toggleMute] = useMute();
  const [alerts, toggleAlerts] = useAlertsSetting();
  const [resultsOpen, setResultsOpen] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [moving, setMoving] = useState(false);
  /** A short explanation shown over the board, such as why a tap did nothing. */
  const [hint, setHint] = useState<string | null>(null);
  // Walking out of a game in progress is asked about first; watching, or a finished game, is not.
  const leave = () => (room.you !== null && room.game!.phase !== 'gameOver' ? setLeaving(true) : send({ t: 'leave' }));
  useGameSounds(room);
  const moveSeat = () => {
    send({ t: 'seatKey' });
    setTab(null);
    setMoving(true);
  };

  // A new turn or phase cancels whatever was half-chosen.
  const stage = `${game.turnNumber}:${game.phase}:${game.currentPlayer}:${game.specialBuildQueue[0] ?? ''}`;
  useEffect(() => {
    setMode(null);
    setDialog(null);
    setHint(null);
  }, [stage]);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), 6000);
    return () => clearTimeout(timer);
  }, [hint]);

  const of = <T extends Action['type']>(type: T) =>
    legal.filter((a): a is Extract<Action, { type: T }> => a.type === type);
  const roads = of('placeRoad');
  const settlements = of('placeSettlement');
  const cities = of('buildCity');
  const robberMoves = of('moveRobber');
  const forced = game.phase === 'setup' || game.freeRoads > 0;
  const seat = you ?? 0;

  const spots: Spots = {
    // With no build button pressed, everything affordable is clickable right away;
    // pressing Road, Settlement or City narrows the board to just that.
    roads: forced || mode === 'road' || mode === null ? roads.map((a) => a.edge) : [],
    settlements: forced || mode === 'settlement' || mode === null ? settlements.map((a) => a.vertex) : [],
    cities: mode === 'city' || mode === null ? cities.map((a) => a.vertex) : [],
    robber: [...new Set(robberMoves.map((a) => a.hex))],
    robberBlocked: [],
  };
  if (robberMoves.length > 0) {
    spots.robberBlocked = game.board.hexes.map((h) => h.id).filter((id) => !spots.robber.includes(id));
  }
  const onRobberBlocked = (hex: number) =>
    setHint(
      hex === game.robberHex
        ? 'The robber is already on that hex. Tap one of the highlighted hexes.'
        : game.config.friendlyRobber
          ? 'Friendly robber is on: a hex next to a player with fewer than 3 points is protected. Tap one of the highlighted hexes.'
          : 'The robber cannot go there. Tap one of the highlighted hexes.',
    );

  const onRobber = (hex: number) => {
    const options = robberMoves.filter((a) => a.hex === hex);
    if (options.length === 1) act(options[0]);
    else if (options.length > 1) setDialog({ kind: 'victim', options });
  };

  const canAct = (type: Action['type']) => legal.some((a) => a.type === type);
  // Only the player whose turn (or build slot) it is gets the build and trade buttons.
  const myTurnToBuild =
    (game.phase === 'main' && game.currentPlayer === you) ||
    (game.phase === 'specialBuild' && game.specialBuildQueue[0] === you);
  const canBuild = !forced && myTurnToBuild;
  const toggle = (next: Exclude<Mode, null>) => setMode((m) => (m === next ? null : next));
  const devPlay: Partial<Record<DevCard, () => void>> = {
    knight: () => act({ type: 'playKnight', player: seat }),
    roadBuilding: () => act({ type: 'playRoadBuilding', player: seat }),
    yearOfPlenty: () => setDialog({ kind: 'plenty' }),
    monopoly: () => setDialog({ kind: 'monopoly' }),
  };
  const devLegal: Record<DevCard, boolean> = {
    knight: canAct('playKnight'),
    roadBuilding: canAct('playRoadBuilding'),
    yearOfPlenty: canAct('playYearOfPlenty'),
    monopoly: canAct('playMonopoly'),
    victoryPoint: false,
  };
  const devCounts = (cards: DevCard[]) =>
    [...new Set(cards)].map((card) => ({ card, count: cards.filter((c) => c === card).length }));
  const mustDiscard = you !== null && game.phase === 'discard' && game.pendingDiscards[you] !== undefined;
  const dialogProps = { game, you: seat, legal, act, onClose: () => setDialog(null) };

  const narrow = useNarrow();
  const [tab, setTab] = useState<Tab | null>(null);
  const [sideTab, setSideTab] = useState<'log' | 'chat'>('log');
  const unread = useUnreadChat(room, narrow ? tab === 'chat' : sideTab === 'chat', sfx.chat);
  const isHost = room.you === room.host;
  const canAskPause = room.you !== null && !isHost && !room.paused && room.game!.phase !== 'gameOver';
  const answering = you !== null && legal.some((a) => a.type === 'respondTrade');
  const yourMove = you !== null && !room.paused && (actingSeat(room) === you || mustDiscard);
  useTurnAlerts(yourMove || answering, alerts);
  const over = game.phase === 'gameOver';
  useEffect(() => {
    if (over) setResultsOpen(true);
  }, [over]);

  const syncDot = (
    <button
      className={connected ? 'sync' : 'sync off'}
      onClick={resync}
      title={connected ? 'Connected and up to date. Press to fetch the game again.' : 'Connection lost. Reconnecting by itself; press to try now.'}
      aria-label={connected ? 'Connected. Press to sync now.' : 'Reconnecting. Press to try now.'}
    >
      <i />
      {!connected && <span>Reconnecting</span>}
    </button>
  );

  const statusBits = (
    <>
      {syncDot}
      <span className="status">
        {yourMove && !over && <b className="your-move-tag">Your move</b>}
        {statusText(room)}
      </span>
      {room.clockHeld && room.timeLeftMs !== null ? (
        <span className="clock" title="The clock is paused while a trade offer is open, for up to one time limit per turn.">
          {Math.ceil(room.timeLeftMs / 1000)}s paused
        </span>
      ) : (
        <Countdown deadline={deadline} mine={yourMove} rolling={game.phase === 'roll'} />
      )}
      <Dice dice={game.dice} rollKey={`${game.turnNumber}:${game.dice?.join('-')}`} />
      {over && !resultsOpen && (
        <button className="btn btn-small btn-primary" onClick={() => setResultsOpen(true)}>
          Results
        </button>
      )}
    </>
  );

  const soundIcon = (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor" />
      {muted ? (
        <path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
      ) : (
        <path d="M15.5 8.5a5 5 0 010 7M18 6a8.5 8.5 0 010 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
      )}
    </svg>
  );

  const boardArea = (
      <div className="board-wrap">
        <Board
          game={game}
          you={you}
          quiet={!forced && mode === null && game.phase !== 'robber'}
          spots={spots}
          onRoad={(edge) => act({ type: 'placeRoad', player: seat, edge })}
          onSettlement={(vertex) => act({ type: 'placeSettlement', player: seat, vertex })}
          onCity={(vertex) => act({ type: 'buildCity', player: seat, vertex })}
          onRobber={onRobber}
          onRobberBlocked={onRobberBlocked}
          movable={canAct('takeBackSettlement') ? (game.setup?.lastVertex ?? null) : null}
          onMove={() => act({ type: 'takeBackSettlement', player: seat })}
        />
        <TradePanel room={room} act={act} onAutoDecline={(seat, on) => send({ t: 'autoDecline', seat, on })} />
        <PauseRequest room={room} send={send} />
        {hint && (
          <button className="board-hint card" onClick={() => setHint(null)}>
            {hint}
          </button>
        )}
        {room.paused && (
          <div className="paused" role="status">
            <div className="card">
              <b>Game paused</b>
              <span className="muted small">
                {room.you === room.host ? 'Press Resume when everyone is ready.' : `Waiting for ${room.members[room.host]?.name ?? 'the host'} to resume.`}
              </span>
            </div>
          </div>
        )}
      </div>
  );

  const bank = (
        <div className="bank" title="Cards left in the bank">
          <span className="muted small">Bank</span>
          {game.bank === null ? (
            <span className="bank-item muted" title="This game keeps the bank's card counts secret">
              counts hidden for this game
            </span>
          ) : (
            <>
              {RESOURCES.map((r) => (
                <span key={r} className="bank-item">
                  <ResourceIcon resource={r} size={16} />
                  {game.bank![r]}
                </span>
              ))}
              <span className="bank-item" title="Development cards left">
                Dev {game.devDeckCount}
              </span>
            </>
          )}
        </div>
  );

  const costs = (
    <CostLegend
      hand={me?.resources ?? undefined}
      left={me ? { Road: me.roadsLeft, Settlement: me.settlementsLeft, City: me.citiesLeft } : undefined}
    />
  );

  // On your own turn a card you hold starts a trade offer giving one of it.
  const quickTrade =
    me !== null && !room.paused && game.phase === 'main' && game.currentPlayer === seat && !game.trade && game.players.length > 1;
  const hand = me && (
          <div className="hand">
            {RESOURCES.map((r) => {
              const count = me.resources![r];
              const inner = (
                <>
                  <ResourceIcon resource={r} size={26} />
                  <b key={count} className="bump">
                    {count}
                  </b>
                  <span>{RESOURCE_LABELS[r]}</span>
                </>
              );
              return quickTrade && count > 0 ? (
                <button
                  key={r}
                  className="res-card res-card-trade"
                  style={{ background: RESOURCE_COLORS[r] }}
                  title={`Offer ${RESOURCE_LABELS[r].toLowerCase()} in a trade`}
                  onClick={() => setDialog({ kind: 'offer', giving: r })}
                >
                  {inner}
                </button>
              ) : (
                <div key={r} className={count > 0 ? 'res-card' : 'res-card empty'} style={{ background: RESOURCE_COLORS[r] }}>
                  {inner}
                </div>
              );
            })}
            <div className="dev-hand">
              {devCounts(me.devCards!).map(({ card, count }) => (
                <button
                  key={card}
                  className="dev-card"
                  disabled={!devLegal[card]}
                  title={DEV_HELP[card]}
                  onClick={devPlay[card]}
                >
                  {DEV_NAMES[card]}
                  {count > 1 && ` ×${count}`}
                </button>
              ))}
              {devCounts(me.newDevCards!).map(({ card, count }) => (
                <span key={card} className="dev-card dev-new" title={`${DEV_HELP[card]}. Bought this turn, playable from your next turn.`}>
                  {DEV_NAMES[card]}
                  {count > 1 && ` ×${count}`} <i>new</i>
                </span>
              ))}
            </div>
          </div>
  );

  const actions = me && (
          <div className="actions">
            {canAct('rollDice') && (
              <button className="btn btn-primary btn-big" onClick={() => act({ type: 'rollDice', player: seat })}>
                Roll dice
              </button>
            )}
            {canBuild && (
              <>
                <button className={mode === 'road' ? 'btn build on' : 'btn build'} disabled={roads.length === 0} onClick={() => toggle('road')}>
                  Road <Cost cost={COSTS.road} />
                </button>
                <button
                  className={mode === 'settlement' ? 'btn build on' : 'btn build'}
                  disabled={settlements.length === 0}
                  onClick={() => toggle('settlement')}
                >
                  Settlement <Cost cost={COSTS.settlement} />
                </button>
                <button className={mode === 'city' ? 'btn build on' : 'btn build'} disabled={cities.length === 0} onClick={() => toggle('city')}>
                  City <Cost cost={COSTS.city} />
                </button>
                <button className="btn build" disabled={!canAct('buyDevCard')} onClick={() => act({ type: 'buyDevCard', player: seat })}>
                  Dev card <Cost cost={COSTS.devCard} />
                </button>
                {game.phase === 'main' && (
                  <>
                    <button
                      className="btn"
                      disabled={me.resourceCount === 0 || game.players.length < 2}
                      onClick={() => setDialog({ kind: 'offer' })}
                    >
                      Trade
                    </button>
                    <button
                      className="btn"
                      disabled={!canAct('bankTrade')}
                      title="Swap 4 of one resource for 1 of another (3 or 2 with a port)"
                      onClick={() => setDialog({ kind: 'bank' })}
                    >
                      Bank trade
                    </button>
                  </>
                )}
              </>
            )}
            {canAct('endTurn') && (
              <button className="btn btn-primary" onClick={() => act({ type: 'endTurn', player: seat })}>
                {game.phase === 'specialBuild' ? 'Pass' : 'End turn'}
              </button>
            )}
          </div>
  );

  const dialogs = (
    <>
      {mustDiscard && <DiscardDialog game={game} you={seat} act={act} />}
      {dialog?.kind === 'bank' && <BankDialog {...dialogProps} />}
      {dialog?.kind === 'offer' && me && (
        <OfferDialog room={room} hand={me.resources!} you={seat} act={act} giving={dialog.giving} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'plenty' && <PlentyDialog {...dialogProps} />}
      {dialog?.kind === 'monopoly' && (
        <Modal title="Monopoly" onClose={() => setDialog(null)}>
          <p className="muted small">Take every card of one resource from all other players.</p>
          <ResourceButtons
            options={RESOURCES}
            onPick={(resource) => {
              act({ type: 'playMonopoly', player: seat, resource });
              setDialog(null);
            }}
          />
        </Modal>
      )}
      {dialog?.kind === 'victim' && (
        <Modal title="Steal from" onClose={() => setDialog(null)}>
          <div className="victims">
            {dialog.options.map((option) => (
              <button
                key={option.victim}
                className="btn btn-wide"
                style={{ borderLeft: `8px solid ${PLAYER_COLORS[option.victim!].fill}` }}
                onClick={() => {
                  act(option);
                  setDialog(null);
                }}
              >
                {room.members[option.victim!]?.name} ({game.players[option.victim!].resourceCount} cards)
              </button>
            ))}
          </div>
        </Modal>
      )}

      {moving && (
        <Modal title="Continue in another browser" onClose={() => setMoving(false)}>
          <p className="muted small">
            Open this link in the other browser or on the other device and your seat moves there. It works once, and
            this browser then leaves the game. Anyone with the link can take your seat, so keep it to yourself.
          </p>
          {seatLink ? (
            <>
              <input className="seat-link" readOnly value={seatLink} onFocus={(e) => e.target.select()} aria-label="Link to move your seat" />
              <div className="results-buttons">
                <button
                  className="btn btn-primary"
                  onClick={() => {
                    void navigator.clipboard?.writeText(seatLink).then(
                      () => setHint('Link copied'),
                      () => setHint('Could not copy. Press and hold the link to copy it.'),
                    );
                  }}
                >
                  Copy link
                </button>
                {typeof navigator.share === 'function' && (
                  <button className="btn" onClick={() => void navigator.share({ title: 'My HexSettle seat', url: seatLink }).catch(() => {})}>
                    Share…
                  </button>
                )}
              </div>
            </>
          ) : (
            <p className="muted small">Making the link…</p>
          )}
        </Modal>
      )}

      {leaving && (
        <Modal title="Leave this game?" onClose={() => setLeaving(false)}>
          <p className="muted small">
            The game carries on without you. Your seat is kept, so you can come back with the code <b>{room.code}</b>, and
            the others can let a bot play for you meanwhile.
            {isHost && ' Another player becomes the host.'}
          </p>
          <button className="btn btn-primary btn-wide" onClick={() => send({ t: 'leave' })}>
            Leave game
          </button>
        </Modal>
      )}

      {over && resultsOpen && (
        <Modal title={statusText(room)} wide>
          <Results room={room} />
          <div className="results-buttons">
            <button className="btn" onClick={() => setResultsOpen(false)}>
              Look at the board
            </button>
            {room.you === room.host ? (
              <button className="btn btn-primary" onClick={() => send({ t: 'backToLobby' })}>
                Back to the lobby
              </button>
            ) : (
              <span className="muted small">The host can start another game.</span>
            )}
          </div>
        </Modal>
      )}
    </>
  );

  if (narrow) {
    // Phones: the board fills the screen, with everything else behind tabs along the bottom.
    const tabs: { id: Tab; label: string; badge?: number; alert?: boolean }[] = [
      { id: 'cards', label: 'Cards', badge: me?.resourceCount },
      { id: 'players', label: 'Players', badge: game.players.length },
      { id: 'log', label: 'Log' },
      { id: 'chat', label: 'Chat', badge: unread > 0 ? unread : undefined, alert: unread > 0 },
      { id: 'menu', label: 'Menu' },
    ];
    return (
      <div className="game phone">
        <header className={yourMove && !over ? 'topbar your-move' : 'topbar'}>{statusBits}</header>
        <PlayerStrip room={room} onOpen={() => setTab((t) => (t === 'players' ? null : 'players'))} />
        {boardArea}
        <footer className="dock">
          {tab && (
            <section className="sheet" aria-label={tabs.find((t) => t.id === tab)!.label}>
              <div className="sheet-head">
                <b>{tab === 'cards' ? 'Your cards, costs and the bank' : tab === 'menu' ? `Game ${room.code}` : tabs.find((t) => t.id === tab)!.label}</b>
                <button className="btn btn-small" onClick={() => setTab(null)}>
                  Close
                </button>
              </div>
              <div className="sheet-body">
                {tab === 'cards' && (
                  <>
                    {hand ?? <p className="muted small">You are watching this game.</p>}
                    {costs}
                    {bank}
                  </>
                )}
                {tab === 'players' && <Players room={room} send={send} />}
                {tab === 'log' && <Log room={room} />}
                {tab === 'chat' && <Chat room={room} send={send} />}
                {tab === 'menu' && (
                  <div className="menu">
                    <div className="menu-buttons">
                      <button className="btn" onClick={toggleMute} aria-pressed={!muted}>
                        {soundIcon} Sound {muted ? 'off' : 'on'}
                      </button>
                      <button className="btn" onClick={toggleAlerts} aria-pressed={alerts} title="Flash the tab title and buzz the phone when it is your move">
                        Turn alerts {alerts ? 'on' : 'off'}
                      </button>
                      {isHost && game.phase !== 'gameOver' && (
                        <button className="btn" onClick={() => send({ t: 'pause', paused: !room.paused })}>
                          {room.paused ? 'Resume game' : 'Pause game'}
                        </button>
                      )}
                      {canAskPause && (
                        <button
                          className="btn"
                          disabled={room.pauseRequest !== null}
                          onClick={() => {
                            send({ t: 'pauseRequest' });
                            setTab(null);
                          }}
                        >
                          Ask to pause
                        </button>
                      )}
                      {room.you !== null && (
                        <button className="btn" title="Carry on playing this seat in another browser or on another device" onClick={moveSeat}>
                          Switch device
                        </button>
                      )}
                      <button
                        className="btn"
                        title="Fetch the game from the server again"
                        onClick={() => {
                          resync();
                          setTab(null);
                        }}
                      >
                        Sync now
                      </button>
                      <button className="btn" onClick={leave}>
                        Leave game
                      </button>
                    </div>
                    <p className="muted small">
                      {connected
                        ? 'Connected. The game checks its connection every few seconds and catches up by itself.'
                        : 'Connection lost. Reconnecting by itself…'}
                    </p>
                    <GameDetails room={room} />
                  </div>
                )}
              </div>
            </section>
          )}
          {me && (
            <div className="dock-row">
              <button className="mini-hand" onClick={() => setTab((t) => (t === 'cards' ? null : 'cards'))} aria-label="Show your cards">
                {RESOURCES.map((r) => (
                  <span key={r} className={me.resources![r] > 0 ? 'mini-res' : 'mini-res empty'} style={{ background: RESOURCE_COLORS[r] }}>
                    <ResourceIcon resource={r} size={14} />
                    {me.resources![r]}
                  </span>
                ))}
              </button>
              {actions}
            </div>
          )}
          <nav className="tabs">
            {tabs.map((t) => (
              <button
                key={t.id}
                className={tab === t.id ? 'tab on' : 'tab'}
                aria-pressed={tab === t.id}
                onClick={() => setTab((current) => (current === t.id ? null : t.id))}
              >
                {t.label}
                {t.badge !== undefined && <span className={t.alert ? 'tab-badge alert' : 'tab-badge'}>{t.badge}</span>}
              </button>
            ))}
          </nav>
        </footer>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="game">
      <header className={yourMove && !over ? 'topbar your-move' : 'topbar'}>
        <span className="brand" title={`Version ${VERSION}`}>
          HexSettle
        </span>
        <span className="room-chip" title="Game code">
          {room.code}
        </span>
        {statusBits}
        <button
          className="btn btn-small btn-icon"
          onClick={toggleMute}
          aria-pressed={!muted}
          aria-label={muted ? 'Turn sound on' : 'Turn sound off'}
          title={muted ? 'Sound is off' : 'Sound is on'}
        >
          {soundIcon}
        </button>
        <button
          className="btn btn-small"
          onClick={toggleAlerts}
          aria-pressed={alerts}
          title="When it is your move and you are looking at another tab, this tab's title flashes"
        >
          Alerts {alerts ? 'on' : 'off'}
        </button>
        {isHost && game.phase !== 'gameOver' && (
          <button className="btn btn-small" onClick={() => send({ t: 'pause', paused: !room.paused })}>
            {room.paused ? 'Resume' : 'Pause'}
          </button>
        )}
        {canAskPause && (
          <button
            className="btn btn-small"
            disabled={room.pauseRequest !== null}
            title="The game pauses if one other player agrees. The host resumes it."
            onClick={() => send({ t: 'pauseRequest' })}
          >
            Ask to pause
          </button>
        )}
        {room.you !== null && (
          <button className="btn btn-small" title="Carry on playing this seat in another browser or on another device" onClick={moveSeat}>
            Switch device
          </button>
        )}
        <button className="btn btn-small" onClick={leave}>
          Leave
        </button>
      </header>

      {boardArea}

      <aside className="side">
        <Players room={room} send={send} />
        {game.bank !== null && bank}
        {costs}
        <div className="side-tabs" role="tablist">
          <button className={sideTab === 'log' ? 'side-tab on' : 'side-tab'} role="tab" aria-selected={sideTab === 'log'} onClick={() => setSideTab('log')}>
            Game log
          </button>
          <button className={sideTab === 'chat' ? 'side-tab on' : 'side-tab'} role="tab" aria-selected={sideTab === 'chat'} onClick={() => setSideTab('chat')}>
            Chat
            {unread > 0 && <span className="tab-badge alert">{unread}</span>}
          </button>
        </div>
        {sideTab === 'log' ? <Log room={room} /> : <Chat room={room} send={send} />}
      </aside>

      {me && (
        <footer className="tray">
          {hand}
          {actions}
        </footer>
      )}

      {dialogs}
    </div>
  );
}
