/**
 * Play many simulated games and report how they went.
 *   npm run sim -- [games per player count] [player counts, e.g. 4,8] [bots|random|mixed|easy|hard]
 * "mixed" seats one bot against random players, to measure how much better it is.
 */
import { botPolicy, defaultConfig, eagerRandomPolicy, simulateGame, totalPoints } from '../src/index';

const games = Number(process.argv[2] ?? 50);
const counts = (process.argv[3] ?? '2,3,4,5,6,7,8').split(',').map(Number);
const mode = process.argv[4] ?? 'bots';

for (const playerCount of counts) {
  let unfinished = 0;
  let actions = 0;
  let turns = 0;
  let botWins = 0;
  const wins = Array<number>(playerCount).fill(0);
  const started = Date.now();
  for (let seed = 1; seed <= games; seed++) {
    const botSeat = seed % playerCount;
    // "mixed": one normal bot against random players. "easy"/"hard": one bot of that level against normal bots.
    const star = mode === 'easy' || mode === 'hard' ? botPolicy(mode) : botPolicy();
    const rest = mode === 'mixed' ? eagerRandomPolicy : botPolicy();
    const policies =
      mode === 'random'
        ? undefined
        : Array.from({ length: playerCount }, (_, seat) => (mode === 'bots' || seat !== botSeat ? rest : star));
    const result = simulateGame(defaultConfig(playerCount, { seed }), { verify: true, policies });
    if (!result.finished) {
      unfinished += 1;
      continue;
    }
    actions += result.actions;
    turns += result.state.turnNumber;
    wins[result.state.winner!] += 1;
    if (result.state.winner === botSeat) botWins += 1;
    if (totalPoints(result.state, result.state.winner!) < result.state.config.victoryPoints) {
      throw new Error(`Seed ${seed}: winner is short of the target`);
    }
  }
  const done = games - unfinished;
  console.log(
    `${playerCount} players (${mode}): ${done}/${games} finished, ` +
      `avg ${Math.round(turns / Math.max(1, done))} turns (${Math.round(turns / Math.max(1, done) / playerCount)} rounds), ` +
      `${Math.round(actions / Math.max(1, done))} actions, ` +
      (mode !== 'bots' && mode !== 'random' ? `featured bot won ${botWins} (even odds would be ${Math.round(done / playerCount)}), ` : `wins by seat [${wins.join(', ')}], `) +
      `${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}
