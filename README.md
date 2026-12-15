# HexSettle

A free online hex board game for 2 to 10 players. Collect wood, brick, sheep,
wheat and ore, build roads, settlements and cities, and trade your way to 10
victory points. Create a game, share a four-letter code, and play with friends
or bots from any phone or computer. No accounts and nothing to install for
players.

**Play now at [hexsettle.com](https://hexsettle.com).** The project hosts the
game there for anyone who wants to start a game without running a server. To
host your own copy, see [Running it](#running-it).

HexSettle is its own game: original name, rules text, artwork and sounds.

![A four-player game in progress: the board, the players, building costs and the game log](docs/screenshots/game.png)

| A trade offer | On a phone | Your cards on a phone |
|---|---|---|
| ![A bot offers one ore for one wheat, with Accept, Counter and Decline buttons](docs/screenshots/trade.png) | ![The board filling a phone screen, with the players in a strip above it](docs/screenshots/phone.png) | ![The phone's cards sheet showing the hand, building costs and the bank](docs/screenshots/phone-cards.png) |

<details>
<summary>The lobby and its options</summary>

![The lobby: players and bots, chat, and the game options](docs/screenshots/lobby.png)

</details>

## What it does

- The hex board game you expect: roll the dice and collect resources, build
  roads, settlements and cities, move the robber on a 7, buy development
  cards, and compete for longest road and largest army
- Maps from 19 to 61 hexes, generated to suit the number of players, in seven
  types: classic, long and narrow, clustered terrain, a ring around a lake,
  two islands, triangle, and square
- Trading between players: offers to everyone or to chosen players,
  counter-offers, "anything" offers that others answer with a price, and
  auto-declining every offer from a player you choose
- Bots at three levels, which can also fill in for a player who drops out
- Lobby options: points to win, turn and placement time limits, balanced dice,
  friendly robber, a build phase between turns, piece counts, a player limit,
  hidden bank counts
- Text chat, a game log, end-of-game statistics
- Pause and pause requests, public game list and quick play, watching a game
- A phone layout with the board full-screen and everything else behind tabs
- Installable: phones and computers can add it to the home screen and open it
  full-screen like an app, with no app store involved
- Games are saved and survive a server restart

## Layout

- `packages/engine` holds the rules, with no network or browser code. A game is
  a plain `GameState` value; `applyAction(state, action)` returns the next state
  or throws `RuleError`. It also holds the bots and the message types shared by
  server and client (`protocol.ts`).
- `packages/server` is a Node server that holds the rooms, referees every move
  with the engine, and sends each browser only what that player may see. It
  also serves the built client.
- `packages/client` is the React and SVG interface: home, lobby and game board.

## Running it

You only need this to host your own copy or to work on the code. To just play,
use [hexsettle.com](https://hexsettle.com).

You need Node 22 or newer.

```bash
npm install
```

Build the client, then run everything on one port (8787, or set `PORT`):

```bash
npm run build
```

```bash
npm start
```

Or with Docker, which serves the game on port 8080 and keeps games in a volume:

```bash
docker compose up -d --build
```

For development, run the server and the Vite dev client in two terminals, then
open the address Vite prints:

```bash
npm run dev:server
```

```bash
npm run dev:client
```

Tests, type checks, and random simulated games:

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run sim -- 100
```

## Settings

All settings are environment variables, and all are optional.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8787` (`8080` in the container) | Port the server listens on. |
| `DATA_DIR` | unset (`/data` in the container) | Folder for saved games and usage counts. Unset, nothing is kept across a restart. |
| `CLIENT_DIR` | `packages/client/dist` | Where the built client is. |
| `SITE_DIR` | unset | Folder of files belonging to your site. A file here is served in place of the one with the same name in the client, so `policy.html` in this folder replaces the privacy and terms page that ships with the game. |
| `SITE_URL` | unset | The address the public reaches your site at, such as `https://games.example`. Gives the link-preview image a full address, which the sites that show previews of shared links need, and turns on `/sitemap.xml`. |
| `TRUST_PROXY` | unset | Set to `1` behind a reverse proxy that sets `X-Forwarded-For` itself. The per-address limits and the usage page then use that address. Leave unset otherwise, or visitors could fake their address. |
| `VITE_SOURCE_URL` | this repository | Build-time. The "Source code" link on the home page. A modified copy should point it at its own source (see License). |

## Hosting it on the internet

- Put a reverse proxy with TLS in front. The game's WebSocket is at `/ws` on the
  same port, so the proxy must pass WebSocket upgrades through.
- Set `TRUST_PROXY=1`, and make sure the proxy overwrites `X-Forwarded-For`
  with the address it saw, not one the visitor supplied.
- Replace the privacy and terms page with your own (`SITE_DIR`). The one that
  ships describes what the software does, not who runs your site.
- The server writes `/robots.txt` itself, letting search engines in everywhere
  but the usage page. With `SITE_URL` set it also serves `/sitemap.xml`. A
  file of either name in `SITE_DIR` replaces it.
- Set `SITE_URL` so a shared link shows a preview image. The image is
  `og.png`; a file of that name in `SITE_DIR` replaces it, which a site under
  another name will want.
- Chat is free text and is not moderated. Say so to your players, as the
  shipped page does.
- The server limits connections and new games per address, the message rate
  per connection, and the total number of games
  (`packages/server/src/limits.ts`). There are no accounts: anyone with a
  game's code can join it before it starts, or watch it.

## Saved games

With `DATA_DIR` set, every room is written to `rooms/<CODE>.json` shortly after
each change and again when the server is told to stop. On start the server
loads them back, and each browser rejoins its own seat automatically. The files
hold each seat's private rejoin key, so keep that folder on the server.

A saved game is upgraded when the shape of the game state has changed in a way
the engine knows how to upgrade, and thrown away otherwise. Bump `STATE_VERSION`
in the engine whenever `GameState` changes shape, and extend `upgradeSavedState`.

## Usage page

`/review` shows visitors per day, games started and finished, and what is
happening right now. It answers only requests from private network addresses
and returns 404 to everyone else. The counts hold no names, game codes or
addresses: visitors are counted by a salted hash that is discarded each day.
`/api/admin/stats` returns the same numbers as JSON.

## Engine notes

- **Maps** are generated from a list of row lengths, so any size works. Presets:
  `small` (19 hexes), `medium` (30), `large` (37), `huge` (44), `giant` (61).
  `mapStyle` picks the type: `classic`, `strip` (long and narrow), `clustered`
  (each terrain dealt in patches), `ring` (land around a lake), `islands` (two
  islands with a channel nothing crosses), `triangle` or `square`.
  `mapRowsFor(preset, style)` gives the row lengths for a size and type.
- **Options** live in `GameConfig`: victory point target, number placement,
  discard limit, friendly robber, the between-turns build phase, bank and deck
  sizes, piece counts.
- **Seeded randomness**: the same seed and the same actions always give the
  same game.
- **Hidden information**: `viewFor(state, player)` strips other players' hands,
  the deck order and the seed. Only views are ever sent to a browser.
- `legalActions(state, player)` lists every available move, for bots and
  interface hints.

House rules for sizes the standard game does not cover (7 or more players,
larger bank and deck) are set in `packages/engine/src/config.ts`.

## Contributing

Issues and pull requests are welcome. The maintainer reviews and merges every
change. [CONTRIBUTING.md](CONTRIBUTING.md) says how to propose one, and
[AGENTS.md](AGENTS.md) holds the rules the code follows, for people and coding
agents alike. Security problems go through [SECURITY.md](SECURITY.md), not a
public issue.

## License

HexSettle is free software under the GNU Affero General Public License,
version 3 or later. See [LICENSE](LICENSE).

In short: you may run, study, change and share it. If you run a changed
version as a site that other people play on, you must offer those players the
source of your version. The "Source code" link on the home page is there for
that; point it at your own repository (`VITE_SOURCE_URL`).

## The name

The license covers the code, not the name. If you run your own copy for the
public or publish a changed version, please give it a different name and do
not present it as the original HexSettle site. The original is
[hexsettle.com](https://hexsettle.com).
