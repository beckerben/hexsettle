import type { Hub } from './hub';
import type { DayStats, Stats } from './stats';

type Snapshot = ReturnType<Stats['snapshot']>;
type Live = ReturnType<Hub['summary']> & { openConnections: number };

const whole = (n: number) => Math.round(n).toLocaleString('en-US');
const sum = (days: DayStats[], key: keyof Omit<DayStats, 'date'>) => days.reduce((n, d) => n + d[key], 0);

function tile(label: string, value: string, note = ''): string {
  return `<div class="tile"><div class="label">${label}</div><div class="value">${value}</div><div class="note">${note}</div></div>`;
}

/** The owner's usage page: plain HTML with no scripts, built fresh on every request. */
export function renderReview(stats: Snapshot, live: Live): string {
  const week = stats.days.slice(0, 7);
  const month = stats.days.slice(0, 30);
  const today = stats.days.find((d) => d.date === stats.today);
  const ended = stats.totals.gamesFinished + stats.totals.gamesAbandoned;
  const average = ended > 0 ? stats.totals.minutesPlayed / ended : 0;
  const finishedGames = stats.recent.filter((g) => g.outcome === 'finished');
  const botWins = finishedGames.filter((g) => g.winner === 'bot').length;
  const peak = Math.max(1, ...month.map((d) => d.visitors));

  const dayRows = month
    .map(
      (d) => `<tr>
        <td>${d.date}</td>
        <td class="num">${d.visitors}</td>
        <td class="bar"><span style="width:${Math.round((d.visitors / peak) * 100)}%"></span></td>
        <td class="num">${d.connections}</td>
        <td class="num">${d.gamesStarted}</td>
        <td class="num">${d.gamesFinished}</td>
        <td class="num">${d.gamesAbandoned}</td>
        <td class="num">${d.humanSeats}</td>
        <td class="num">${d.botSeats}</td>
        <td class="num">${whole(d.minutesPlayed)}</td>
      </tr>`,
    )
    .join('');

  const gameRows = stats.recent
    .slice(0, 40)
    .map(
      (g) => `<tr>
        <td>${g.at.slice(0, 16).replace('T', ' ')}</td>
        <td>${g.outcome === 'finished' ? 'Finished' : 'Abandoned'}</td>
        <td class="num">${g.humans}</td>
        <td class="num">${g.bots}</td>
        <td class="num">${g.hexes}</td>
        <td class="num">${g.turns}</td>
        <td class="num">${whole(g.minutes)}</td>
        <td>${g.winner === null ? '' : g.winner === 'bot' ? 'A bot' : 'A person'}</td>
        <td>${g.listed ? 'Public list' : 'By code'}</td>
      </tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="60">
<title>HexSettle usage</title>
<style>
  :root { --bg:#f6f2e8; --panel:#fffdf8; --ink:#26221b; --muted:#6f675a; --line:#ddd3bd; --accent:#1f6f9f; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#16191d; --panel:#1f2329; --ink:#ebe6da; --muted:#9a968c; --line:#333942; --accent:#5aaedc; }
  }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px 16px 48px; background:var(--bg); color:var(--ink); font:15px/1.45 system-ui, sans-serif; }
  main { max-width:1040px; margin:0 auto; }
  h1 { margin:0 0 2px; font-size:1.6rem; }
  h2 { margin:32px 0 10px; font-size:1.05rem; }
  p { margin:0; color:var(--muted); }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:10px; margin-top:16px; }
  .tile { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:12px 14px; }
  .label { color:var(--muted); font-size:.82rem; }
  .value { font-size:1.7rem; font-weight:700; font-variant-numeric:tabular-nums; }
  .note { color:var(--muted); font-size:.8rem; min-height:1.1em; }
  .scroll { overflow-x:auto; background:var(--panel); border:1px solid var(--line); border-radius:12px; }
  table { border-collapse:collapse; width:100%; white-space:nowrap; }
  th, td { padding:7px 12px; text-align:left; border-bottom:1px solid var(--line); }
  tr:last-child td { border-bottom:0; }
  th { color:var(--muted); font-size:.8rem; font-weight:600; }
  .num { text-align:right; font-variant-numeric:tabular-nums; }
  .bar { width:140px; }
  .bar span { display:block; height:10px; min-width:1px; background:var(--accent); border-radius:5px; }
  .empty { padding:16px; color:var(--muted); }
</style>
</head>
<body>
<main>
  <h1>HexSettle usage</h1>
  <p>Counting since ${stats.since.slice(0, 10)}. Days are in UTC. This page refreshes every minute and is only served on the private network.</p>

  <h2>Right now</h2>
  <div class="tiles">
    ${tile('People in a game or lobby', whole(live.peopleConnected), `${live.openConnections} open connections`)}
    ${tile('Games being played', whole(live.playing), `${live.finished} finished, still open`)}
    ${tile('Lobbies waiting', whole(live.lobbies))}
    ${tile('Watching', whole(live.watchers))}
  </div>

  <h2>Visitors</h2>
  <div class="tiles">
    ${tile('Today', whole(today?.visitors ?? 0), `${today?.connections ?? 0} connections`)}
    ${tile('Last 7 days', whole(sum(week, 'visitors')), 'daily visitors added up')}
    ${tile('Last 30 days', whole(sum(month, 'visitors')), 'daily visitors added up')}
    ${tile('All time', whole(stats.totals.visitors), `${whole(stats.totals.connections)} connections`)}
  </div>
  <p style="margin-top:8px">A visitor is one network address on one day. Someone who comes back the next day counts again, and a household sharing one address counts once.</p>

  <h2>Games</h2>
  <div class="tiles">
    ${tile('Started', whole(stats.totals.gamesStarted), `${whole(sum(week, 'gamesStarted'))} in the last 7 days`)}
    ${tile('Played to a win', whole(stats.totals.gamesFinished), `${whole(stats.totals.gamesAbandoned)} abandoned`)}
    ${tile('Average length', `${whole(average)} min`, `${whole(stats.totals.minutesPlayed / 60)} hours in total`)}
    ${tile('Seats taken by people', whole(stats.totals.humanSeats), `${whole(stats.totals.botSeats)} by bots`)}
    ${tile('Won by a bot', finishedGames.length ? `${Math.round((botWins / finishedGames.length) * 100)}%` : 'n/a', `of the last ${finishedGames.length} finished games`)}
  </div>

  <h2>By day (last 30)</h2>
  <div class="scroll">${
    month.length
      ? `<table>
    <tr><th>Day</th><th class="num">Visitors</th><th></th><th class="num">Connections</th><th class="num">Started</th><th class="num">Finished</th><th class="num">Abandoned</th><th class="num">People seated</th><th class="num">Bots seated</th><th class="num">Minutes played</th></tr>
    ${dayRows}
  </table>`
      : '<div class="empty">Nothing recorded yet.</div>'
  }</div>

  <h2>Recent games</h2>
  <div class="scroll">${
    stats.recent.length
      ? `<table>
    <tr><th>Ended (UTC)</th><th>Result</th><th class="num">People</th><th class="num">Bots</th><th class="num">Hexes</th><th class="num">Turns</th><th class="num">Minutes</th><th>Winner</th><th>Joined through</th></tr>
    ${gameRows}
  </table>`
      : '<div class="empty">No games have ended yet.</div>'
  }</div>
</main>
</body>
</html>`;
}
