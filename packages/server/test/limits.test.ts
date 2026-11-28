import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { TokenBucket, WindowCounter, addressOf, sameOrigin } from '../src/limits';

const request = (headers: Record<string, string>, remoteAddress = '10.0.0.5') =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

describe('limits', () => {
  it('allows a burst of messages, then only the steady rate', () => {
    const bucket = new TokenBucket(3, 1, 0);
    expect([bucket.take(0), bucket.take(0), bucket.take(0), bucket.take(0)]).toEqual([true, true, true, false]);
    expect(bucket.take(1000)).toBe(true);
    expect(bucket.take(1000)).toBe(false);
  });

  it('counts events per address inside a window', () => {
    const counter = new WindowCounter(2, 1000);
    expect([counter.allow('a', 0), counter.allow('a', 10), counter.allow('a', 20)]).toEqual([true, true, false]);
    expect(counter.allow('b', 20)).toBe(true);
    expect(counter.allow('a', 1005)).toBe(true);
  });

  it('reads the visitor address from the proxy header only when told to trust it', () => {
    const req = request({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
    expect(addressOf(req, true)).toBe('203.0.113.9');
    expect(addressOf(req, false)).toBe('10.0.0.5');
  });

  it('accepts a handshake from its own site and refuses one from another', () => {
    expect(sameOrigin(request({ host: 'game.example', origin: 'https://game.example' }))).toBe(true);
    expect(sameOrigin(request({ host: 'game.example', origin: 'https://evil.example' }))).toBe(false);
    expect(sameOrigin(request({ host: 'game.example' }))).toBe(true);
  });
});
