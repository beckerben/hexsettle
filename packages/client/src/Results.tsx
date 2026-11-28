import { RESOURCES, bagTotal, type RoomView } from '@hexsettle/engine';
import { PLAYER_COLORS } from './theme';

/** Chance of each total with two dice, in 36ths. */
const WAYS = [0, 0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1];

/** How often each total came up, with a tick at the count an even spread would give. */
function DiceChart({ rolls }: { rolls: number[] }) {
  const total = rolls.reduce((a, b) => a + b, 0);
  const expected = (n: number) => (total * WAYS[n]) / 36;
  const top = Math.max(1, ...rolls, ...WAYS.map((_, n) => expected(n)));
  return (
    <div className="dice-chart" role="img" aria-label={`Dice totals over ${total} rolls`}>
      {Array.from({ length: 11 }, (_, i) => i + 2).map((n) => (
        <div key={n} className="dice-col" title={`${n}: rolled ${rolls[n]} times, ${expected(n).toFixed(1)} expected`}>
          <span className="dice-count">{rolls[n]}</span>
          <div className="dice-track">
            <div className={n === 7 ? 'dice-bar seven' : 'dice-bar'} style={{ height: `${(rolls[n] / top) * 100}%` }} />
            <div className="dice-expected" style={{ bottom: `${(expected(n) / top) * 100}%` }} />
          </div>
          <b>{n}</b>
        </div>
      ))}
    </div>
  );
}

/** The end-of-game summary: scores, dice, and what happened to each player's cards. */
export function Results({ room }: { room: RoomView }) {
  const game = room.game!;
  const { stats } = game;
  const name = (seat: number) => room.members[seat]?.name ?? `Player ${seat + 1}`;
  const ranked = [...game.players].sort((a, b) => (b.totalPoints ?? b.publicPoints) - (a.totalPoints ?? a.publicPoints));
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const totalRolls = sum(stats.rolls);
  const thefts = stats.stolen
    .flatMap((row, thief) => row.map((count, victim) => ({ thief, victim, count })))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count);

  return (
    <div className="results">
      <div className="results-scroll">
        <table className="results-table">
          <thead>
            <tr>
              <th>Player</th>
              <th title="Victory points">Pts</th>
              <th title="Cards received from dice rolls">Rolled in</th>
              <th title="Cards missed because the robber sat on the hex">Blocked</th>
              <th title="Cards stolen from others, and cards others stole from this player">Stole / lost</th>
              <th title="Cards given up when a 7 was rolled">Discarded</th>
              <th title="Trades made with other players, and with the bank">Trades</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((p) => (
              <tr key={p.id} className={p.id === game.winner ? 'winner' : undefined}>
                <td>
                  <span className="swatch" style={{ background: PLAYER_COLORS[p.id].fill }} />
                  <span className="member-name">{name(p.id)}</span>
                </td>
                <td>
                  <b>{p.totalPoints ?? p.publicPoints}</b>
                </td>
                <td title={RESOURCES.map((r) => `${stats.produced[p.id][r]} ${r}`).join(', ')}>{bagTotal(stats.produced[p.id])}</td>
                <td>{stats.blocked[p.id]}</td>
                <td>
                  {sum(stats.stolen[p.id])} / {sum(stats.stolen.map((row) => row[p.id]))}
                </td>
                <td>{stats.discarded[p.id]}</td>
                <td title="With players / with the bank">
                  {stats.playerTrades[p.id]} / {stats.bankTrades[p.id]}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3>
        Dice <span className="muted small">{totalRolls} rolls · the line marks an even spread</span>
      </h3>
      <DiceChart rolls={stats.rolls} />

      {thefts.length > 0 && (
        <>
          <h3>Who robbed whom</h3>
          <ul className="thefts">
            {thefts.slice(0, 8).map((t) => (
              <li key={`${t.thief}-${t.victim}`}>
                <span className="swatch" style={{ background: PLAYER_COLORS[t.thief].fill }} />
                {name(t.thief)}
                <span className="muted">took {t.count} from</span>
                <span className="swatch" style={{ background: PLAYER_COLORS[t.victim].fill }} />
                {name(t.victim)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
