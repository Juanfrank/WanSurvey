import { isIP } from 'node:net';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { NextFunction, Request, Response } from 'express';
import { sendError } from './problem.js';

const WINDOW_MS = 60_000;

/**
 * Who one address is, for counting: IPv4 as it is, IPv6 by its /64 (one subscriber's network,
 * where a client picks a new address at will); an IPv4 address written as IPv6 (`::ffff:…`, in
 * either form) is that IPv4 address.
 */
export function ipKey(ip: string): string {
  const addr = ip.replace(/%.*/s, '').toLowerCase();
  if (isIP(addr) !== 6) return ip;
  // The eight 16-bit groups; a dotted IPv4 ending is two of them.
  const parse = (part: string) =>
    part
      ? part.split(':').flatMap((g) => {
          if (!g.includes('.')) return [parseInt(g, 16)];
          const [a, b, c, d] = g.split('.').map(Number) as [number, number, number, number];
          return [a * 256 + b, c * 256 + d];
        })
      : [];
  const [head, tail] = addr.split('::') as [string, string | undefined];
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const groups = [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
  // A valid IPv6 address (checked above) has all eight.
  const [hi, lo] = groups.slice(6);
  if (
    groups.slice(0, 5).every((g) => g === 0) &&
    groups[5] === 0xffff &&
    hi !== undefined &&
    lo !== undefined
  ) {
    return [Math.floor(hi / 256), hi % 256, Math.floor(lo / 256), lo % 256].join('.');
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

/**
 * Requests per key over a sliding minute, in this process's memory: the last full window's
 * count, weighted by how much of it the minute still covers, plus the current one's. At most
 * `maxKeys` addresses are kept; past that, those idle for two windows go, then the least recently seen.
 */
export class SlidingCounter {
  private readonly keys = new Map<string, { start: number; prev: number; cur: number }>();

  constructor(
    private readonly windowMs = WINDOW_MS,
    private readonly maxKeys = 100_000,
  ) {}

  /** Counts one request and gives the requests in the last window, this one included. */
  hit(key: string, now = Date.now()): number {
    let c = this.keys.get(key);
    if (!c) {
      if (this.keys.size >= this.maxKeys) this.prune(now);
      c = { start: now, prev: 0, cur: 0 };
      this.keys.set(key, c);
    } else {
      // Most recently seen last: when the map is full, the least recently seen go first.
      this.keys.delete(key);
      this.keys.set(key, c);
    }
    if (now - c.start >= this.windowMs) {
      const windows = Math.floor((now - c.start) / this.windowMs);
      c.prev = windows === 1 ? c.cur : 0;
      c.cur = 0;
      c.start += windows * this.windowMs;
    }
    c.cur++;
    const left = 1 - (now - c.start) / this.windowMs;
    return Math.floor(c.prev * left) + c.cur;
  }

  /** The requests in the last window, without counting one. */
  peek(key: string, now = Date.now()): number {
    const c = this.keys.get(key);
    if (!c) return 0;
    const windows = Math.floor((now - c.start) / this.windowMs);
    const prev = windows === 0 ? c.prev : windows === 1 ? c.cur : 0;
    const cur = windows === 0 ? c.cur : 0;
    const left = 1 - (now - c.start - windows * this.windowMs) / this.windowMs;
    return Math.floor(prev * left) + cur;
  }

  get size() {
    return this.keys.size;
  }

  private prune(now: number) {
    for (const [k, v] of this.keys) if (now - v.start >= 2 * this.windowMs) this.keys.delete(k);
    // Still full (many addresses at once): the least recently seen go, a tenth of the room at a time.
    if (this.keys.size >= this.maxKeys) {
      let drop = this.keys.size - Math.floor(this.maxKeys * 0.9);
      for (const k of this.keys.keys()) {
        if (drop-- <= 0) break;
        this.keys.delete(k);
      }
    }
  }
}

/**
 * A ceiling on the requests from one address over all routes together, before the body is read
 * or anything else runs (the throttler's per-route limits apply later, on routes that exist).
 * Counted in Redis with the rate limits when it is configured (a fixed minute shared by every
 * instance), else in this process (a sliding minute). /health is not counted; the web app's
 * files are served before this. 0 turns it off.
 */
export function ipRateLimit(limit: number, storage?: ThrottlerStorage) {
  const local = new SlidingCounter();
  const refuse = (req: Request, res: Response, retryAfter: number) => {
    res.setHeader('Retry-After', String(Math.max(1, retryAfter)));
    sendError(req, res, 429, {
      statusCode: 429,
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests from this address; please wait a moment',
    });
  };
  return (req: Request, res: Response, next: NextFunction) => {
    if (limit <= 0 || req.path === '/health' || req.path === '/health/') return next();
    const key = ipKey(String(req.ip ?? 'unknown'));
    if (!storage) {
      if (local.hit(key) > limit) return refuse(req, res, WINDOW_MS / 1000);
      return next();
    }
    storage.increment(key, WINDOW_MS, limit, 0, 'ip-total').then(
      (r) => (r.totalHits > limit ? refuse(req, res, r.timeToExpire) : next()),
      // The storage counts here by itself when Redis fails; anything else lets the request by.
      () => next(),
    );
  };
}
