# Working on HexSettle

Guidance for anyone changing this code, people and coding agents alike. It
describes how the project is put together and the rules that keep it
consistent. For how to propose a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Shape of the project

An npm workspaces monorepo in TypeScript (ES modules), Node 22 or newer.

| Package | What belongs there |
|---|---|
| `packages/engine` | The rules, the bots, the map generator, and the message types shared by server and client. No network, file or browser code. |
| `packages/server` | Rooms, seats, clocks, chat, saving, rate limits. It referees every move with the engine and serves the built client. Runs from source with `tsx`. |
| `packages/client` | The React and SVG interface, built with Vite. |

## Commands

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run build
```

`npm run build` does not type-check. Run `npm run typecheck` as well, every time.

## Rules that must hold

**The engine is pure.** `applyAction(state, action)` returns a new state or
throws `RuleError`. It never reads the clock, the network or `Math.random`:
randomness comes from the seeded generator in the state, so the same seed and
actions always give the same game.

**The server decides, the client asks.** Every rule is enforced in the engine
and every room rule in the server. The client may hide a button, but nothing
may rely on the client for correctness.

**Hidden information stays hidden.** Browsers only ever receive
`viewFor(state, viewer)`, never the state. Anything new on the state needs a
decision about who may see it. Log lines (`packages/server/src/describe.ts`)
and chat must not reveal a hidden card, and a seat's `clientId` must never be
sent to another player.

**Saved games survive updates.** If the shape of `GameState` changes, bump
`STATE_VERSION` and extend `upgradeSavedState` so games saved by the previous
version load. Room options get their defaults merged in on load, so a new
option needs a default in `DEFAULT_ROOM_OPTIONS`.

**New actions are complete.** A new action needs: the rule in `applyAction`,
an entry in `legalActions` where it applies, a log line, a decision about what
bots do with it, and a check that the server's time-out fallback
(`Hub.safest`) cannot pick it by accident.

**Input from a browser is untrusted.** Validate and clamp every field of every
message on the server, including option values, text lengths and seat numbers.

**It stays an original game.** No names, artwork, sounds, rules text or board
layouts taken from other games. Sounds are synthesized in the browser; there
are no audio files.

## Tests

- A rule change comes with a test in `packages/engine/test`.
- A room, lobby, clock or chat change comes with a test in
  `packages/server/test`, using the fake connections there and fake timers.
- Bot changes must keep the simulation tests passing: bots finish games of
  every size without breaking a rule.
- Interface changes have no automated tests. Check them in a browser at a
  computer width and a phone width (about 390 pixels) before proposing them.

## Interface

- Every screen must work on a phone: the board fills the screen and everything
  else sits behind the tabs along the bottom. No horizontal scrolling.
- Text is plain and short, written for someone who has never played. Say what
  a button does, not how it works.
- A control that cannot be used is hidden or explained, never silently dead.
- Color is never the only signal: pair it with text, an icon or a shape.
- Styles are plain CSS in `styles.css`. No CSS framework, no inline scripts,
  and no third-party scripts or fonts loaded at run time.

## Code style

- Two-space indentation, single quotes, semicolons, lines up to about 140
  characters. Match the file you are in.
- Comments say why, in a sentence, where the code alone would not. No
  commented-out code.
- No new runtime dependency without discussing it in an issue first. The
  server depends on `ws` and the client on React, and that is deliberate.
- Names, comments and text shown to players are in plain English with
  American spelling ("color", "center", "license").

## Commits and pull requests

- One change per pull request, small enough to review in one sitting.
- Commit subjects are a single imperative sentence saying what changed:
  "Let the offering player change an open trade offer".
- No tool or AI attribution lines in commit messages or pull requests.
- The maintainer approves and merges every change. Do not merge your own.
