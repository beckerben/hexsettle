import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ServerMessage } from '@hexsettle/engine';
import { Hub, type Conn } from './hub';
import { LIMITS, TokenBucket, WindowCounter, addressOf, sameOrigin } from './limits';
import { renderReview } from './review';
import { FileRoomStore } from './roomStore';
import { robotsTxt, siteUrl, sitemapXml, withSiteUrl } from './shell';
import { Stats, isPrivateAddress } from './stats';

const PORT = Number(process.env.PORT ?? 8787);
const here = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.resolve(process.env.CLIENT_DIR ?? path.join(here, '../../client/dist'));
// Optional folder of files belonging to one particular site (its own privacy and terms page,
// say). A file here is served in place of the one with the same name in the built client.
const SITE_DIR = process.env.SITE_DIR ? path.resolve(process.env.SITE_DIR) : null;
// The address the public reaches this site at, such as https://games.example. Used for the
// link-preview image and the sitemap, which need a full address.
const SITE_URL = siteUrl(process.env.SITE_URL);
const MAX_MESSAGE_BYTES = 16 * 1024;
// Set when running behind a reverse proxy that supplies the visitor's address in X-Forwarded-For.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

// Where usage counts are kept between restarts. Unset (as in development) keeps them in memory.
const stats = new Stats(process.env.DATA_DIR ?? null);
// With a data directory, games are also saved there and picked up again after a restart.
const store = process.env.DATA_DIR ? new FileRoomStore(process.env.DATA_DIR) : undefined;
// The built page names its script and style files by their contents, so its hash changes with
// every release. Browsers left open across an update compare it and offer to reload.
const indexFile = path.join(CLIENT_DIR, 'index.html');
const build = existsSync(indexFile) ? createHash('sha256').update(readFileSync(indexFile)).digest('hex').slice(0, 12) : undefined;
const hub = new Hub({
  onEvent: (event) => stats.record(event),
  store,
  build,
  lobbyGraceMs: 20_000,
  hostGraceMs: 30_000,
  takeoverWaitMs: 20_000,
});
if (hub.roomCount > 0) console.log(`Restored ${hub.roomCount} saved game(s)`);

/** The file a path names, looking in the site's own folder first. Null when it names no file. */
function staticFile(pathname: string): string | null {
  let wanted: string;
  try {
    wanted = path.normalize(decodeURIComponent(pathname));
  } catch {
    return null;
  }
  for (const root of [SITE_DIR, CLIENT_DIR]) {
    if (!root) continue;
    const file = path.join(root, wanted);
    if (file.startsWith(root + path.sep) && existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: hub.roomCount }));
    return;
  }
  if (url.pathname === '/review' || url.pathname.startsWith('/api/admin/')) {
    // The owner's usage page. Anyone not on the private network is told it does not exist.
    if (!isPrivateAddress(addressOf(req, TRUST_PROXY))) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const live = { ...hub.summary(), openConnections: wss.clients.size };
    if (url.pathname === '/review') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(renderReview(stats.snapshot(), live));
    } else if (url.pathname === '/api/admin/stats') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ live, ...stats.snapshot() }));
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    }
    return;
  }
  // A site's own robots.txt or sitemap.xml (in SITE_DIR) wins; otherwise they are written here.
  const own = staticFile(url.pathname);
  if (!own && url.pathname === '/robots.txt') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(robotsTxt(SITE_URL));
    return;
  }
  if (!own && url.pathname === '/sitemap.xml') {
    res.writeHead(SITE_URL ? 200 : 404, { 'content-type': SITE_URL ? 'application/xml; charset=utf-8' : 'text/plain' });
    res.end(SITE_URL ? sitemapXml(SITE_URL) : 'Not found');
    return;
  }
  // Serve the built client; anything that is not a file gets the app shell.
  const file = own ?? path.join(CLIENT_DIR, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('The client has not been built yet. Run: npm run build');
    return;
  }
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (SITE_URL && path.basename(file) === 'index.html') {
    res.end(withSiteUrl(readFileSync(file, 'utf8'), SITE_URL));
    return;
  }
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: MAX_MESSAGE_BYTES,
  verifyClient: (info: { req: IncomingMessage }) => sameOrigin(info.req),
});
const alive = new WeakMap<WebSocket, boolean>();
const openByAddress = new Map<string, number>();
const roomCreations = new WindowCounter(LIMITS.roomsPerAddress, LIMITS.roomWindowMs);

wss.on('connection', (socket, req) => {
  const address = addressOf(req, TRUST_PROXY);
  const open = (openByAddress.get(address) ?? 0) + 1;
  openByAddress.set(address, open);
  socket.on('close', () => {
    const left = (openByAddress.get(address) ?? 1) - 1;
    if (left <= 0) openByAddress.delete(address);
    else openByAddress.set(address, left);
  });
  if (open > LIMITS.connectionsPerAddress) {
    socket.close(1008, 'Too many connections');
    return;
  }

  stats.visit(address);
  alive.set(socket, true);
  const bucket = new TokenBucket(LIMITS.messageBurst, LIMITS.messagesPerSecond);
  const conn: Conn = {
    send(message: ServerMessage) {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    },
  };
  socket.on('pong', () => alive.set(socket, true));
  socket.on('message', (data) => {
    if (!bucket.take()) {
      socket.close(1008, 'Too many messages');
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data.toString());
    } catch {
      conn.send({ t: 'error', message: 'Malformed message' });
      return;
    }
    const kind = (message as { t?: unknown } | null)?.t;
    if ((kind === 'create' || kind === 'quickPlay') && !roomCreations.allow(address)) {
      conn.send({ t: 'error', message: 'You have started a lot of games. Try again in a few minutes.' });
      return;
    }
    hub.handle(conn, message);
  });
  socket.on('close', () => hub.disconnect(conn));
  socket.on('error', () => socket.terminate());
});

// Drop connections that stopped answering (a phone that went to sleep or lost its signal, say),
// so the table sees that player as away within 10 to 20 seconds.
setInterval(() => {
  for (const socket of wss.clients) {
    if (!alive.get(socket)) {
      socket.terminate();
      continue;
    }
    alive.set(socket, false);
    socket.ping();
  }
}, 10_000);

setInterval(() => {
  hub.sweep();
  roomCreations.prune();
}, 10 * 60 * 1000);

// Save the counts and every game when the container is stopped (an update, a restart).
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    stats.flush();
    // Save before any connection closes: a closing connection in a lobby gives up its seat,
    // and exiting right away means those closes are never processed.
    hub.saveAll();
    process.exit(0);
  });
}

// One unexpected error must not end every game in progress: log it and keep serving.
process.on('uncaughtException', (error) => console.error('Uncaught error', error));
process.on('unhandledRejection', (reason) => console.error('Unhandled rejection', reason));

server.listen(PORT, () => {
  console.log(`HexSettle listening on http://localhost:${PORT}`);
});
