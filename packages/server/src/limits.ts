import type { IncomingMessage } from 'node:http';

/**
 * Small guards for running on the open internet. They are generous enough that
 * a household sharing one address never notices them.
 */

export const LIMITS = {
  /** Open connections from one address (a family of 8 with a few spare tabs fits easily). */
  connectionsPerAddress: 40,
  /** Messages a connection may send in a burst, and how fast that allowance refills. */
  messageBurst: 40,
  messagesPerSecond: 10,
  /** New games one address may create in a ten-minute window. */
  roomsPerAddress: 10,
  roomWindowMs: 10 * 60 * 1000,
};

/** The visitor's address. Behind a reverse proxy it comes from X-Forwarded-For, which the proxy must set itself. */
export function addressOf(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * Browsers always send Origin on a WebSocket handshake. Requiring it to match
 * the host stops another website from opening a connection through a visitor's
 * browser. Tools that send no Origin are not a browser and are let through.
 */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** Allows short bursts but caps the steady rate. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private burst: number,
    private perSecond: number,
    now = Date.now(),
  ) {
    this.tokens = burst;
    this.last = now;
  }

  take(now = Date.now()): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** Counts events per key inside a sliding window. */
export class WindowCounter {
  private events = new Map<string, number[]>();

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const recent = (this.events.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) {
      this.events.set(key, recent);
      return false;
    }
    recent.push(now);
    this.events.set(key, recent);
    return true;
  }

  /** Forget keys with nothing recent, so the map cannot grow without bound. */
  prune(now = Date.now()): void {
    for (const [key, times] of this.events) {
      if (times.every((t) => now - t >= this.windowMs)) this.events.delete(key);
    }
  }
}
