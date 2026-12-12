import { type ExecutionContext } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import { Redis } from 'ioredis';
import { IS_PUBLIC } from './auth-context.js';
import { HOST_PREFIX, SESSION_COOKIE } from './cookies.js';
import { ipKey, SlidingCounter } from './ip-limit.js';
import { credentialHash, isKnownAnywhere, shareCredentialsThrough } from './known-credentials.js';
import { tooManyRequests } from './errors.js';

/** How long the first request waits for Redis to connect (ioredis's default is 10 s). */
const REDIS_CONNECT_TIMEOUT_MS = 3_000;

/**
 * Rate-limit counters in Redis, so every API instance counts the same requests (in memory,
 * N instances would allow N times the limit). A fixed window per key; blocking when asked.
 * If Redis cannot answer, this instance counts on its own until it is back: the limits hold
 * (per instance, so a little looser), and sign-in can still not be guessed at freely, while
 * ordinary work goes on under limits set well above it.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly redis: Redis;
  /** Counters while Redis is unreachable: key → hits, window end, block end. */
  private readonly local = new Map<string, { hits: number; until: number; blocked: number }>();
  /** Flags while Redis is unreachable: key → until. */
  private readonly flags = new Map<string, number>();

  constructor(url: string) {
    this.redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      // The first request connects: a Redis that does not answer holds it at most this long
      // before it falls back to the local counters.
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
      connectionName: 'wansurvey-throttle',
    });
    this.redis.on('error', () => {
      // Reported by the requests that fail open; the connection retries by itself.
    });
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const k = `throttle:${throttlerName}:${key}`;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      const [hits, ttlMs, blockMs] = (await this.redis.eval(
        `local hits = redis.call('INCR', KEYS[1])
         if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
         local ttl = redis.call('PTTL', KEYS[1])
         local block = redis.call('PTTL', KEYS[2])
         if block < 0 and hits > tonumber(ARGV[2]) and tonumber(ARGV[3]) > 0 then
           redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
           block = tonumber(ARGV[3])
         end
         return {hits, ttl, block}`,
        2,
        k,
        `${k}:blocked`,
        String(ttl),
        String(limit),
        String(blockDuration),
      )) as [number, number, number];
      const isBlocked = blockMs > 0;
      return {
        totalHits: hits,
        timeToExpire: Math.max(0, Math.ceil(ttlMs / 1000)),
        isBlocked,
        timeToBlockExpire: isBlocked ? Math.ceil(blockMs / 1000) : 0,
      };
    } catch {
      return this.countHere(k, ttl, limit, blockDuration);
    }
  }

  /**
   * A counter's hits in its current window and the seconds left of it, without counting one
   * (in this process's memory while Redis cannot answer, as `increment`).
   */
  async peek(
    key: string,
    throttlerName: string,
  ): Promise<{ totalHits: number; timeToExpire: number }> {
    const k = `throttle:${throttlerName}:${key}`;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      const [hits, ttlMs] = (await this.redis.eval(
        `return {tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1])}`,
        1,
        k,
      )) as [number, number];
      return { totalHits: hits, timeToExpire: Math.max(0, Math.ceil(ttlMs / 1000)) };
    } catch {
      const now = Date.now();
      const c = this.local.get(k);
      if (!c || c.until <= now) return { totalHits: 0, timeToExpire: 0 };
      return { totalHits: c.hits, timeToExpire: Math.ceil((c.until - now) / 1000) };
    }
  }

  /**
   * Sets a flag (a key that exists for `ttlMs`). With `onlyIfAbsent`, only when it is not set:
   * true when it was set now. In this process's memory while Redis cannot answer.
   */
  async setFlag(key: string, ttlMs: number, onlyIfAbsent = false): Promise<boolean> {
    const k = `flag:${key}`;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      const r = onlyIfAbsent
        ? await this.redis.set(k, '1', 'PX', ttlMs, 'NX')
        : await this.redis.set(k, '1', 'PX', ttlMs);
      return r === 'OK';
    } catch {
      const now = Date.now();
      if (onlyIfAbsent && (this.flags.get(k) ?? 0) > now) return false;
      if (this.flags.size > 50_000)
        for (const [f, until] of this.flags) if (until <= now) this.flags.delete(f);
      this.flags.set(k, now + ttlMs);
      return true;
    }
  }

  async hasFlag(key: string): Promise<boolean> {
    const k = `flag:${key}`;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      return (await this.redis.exists(k)) === 1;
    } catch {
      return (this.flags.get(k) ?? 0) > Date.now();
    }
  }

  async clearFlag(key: string): Promise<void> {
    const k = `flag:${key}`;
    this.flags.delete(k);
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.del(k);
    } catch {
      // Gone here; Redis's copy expires by itself.
    }
  }

  /** The same fixed window, in this process's memory. */
  countHere(k: string, ttl: number, limit: number, blockDuration: number): ThrottlerStorageRecord {
    const now = Date.now();
    if (this.local.size > 50_000)
      for (const [key, v] of this.local)
        if (v.until <= now && v.blocked <= now) this.local.delete(key);
    let c = this.local.get(k);
    if (!c || c.until <= now) {
      c = { hits: 0, until: now + ttl, blocked: c && c.blocked > now ? c.blocked : 0 };
      this.local.set(k, c);
    }
    c.hits++;
    if (c.blocked <= now && c.hits > limit && blockDuration > 0) c.blocked = now + blockDuration;
    const isBlocked = c.blocked > now;
    return {
      totalHits: c.hits,
      timeToExpire: Math.max(0, Math.ceil((c.until - now) / 1000)),
      isBlocked,
      timeToBlockExpire: isBlocked ? Math.ceil((c.blocked - now) / 1000) : 0,
    };
  }

  async close() {
    if (this.redis.status === 'ready') await this.redis.quit().catch(() => undefined);
    this.redis.disconnect();
  }
}

let shared: RedisThrottlerStorage | null = null;

/** The storage for this process: Redis when configured, else Nest's in-memory default. */
export function throttleStorage(redisUrl: string | undefined) {
  if (!redisUrl) return undefined;
  if (!shared) {
    const s = new RedisThrottlerStorage(redisUrl);
    shared = s;
    // Sessions and keys accepted on one instance are known to all (`known-credentials.ts`).
    shareCredentialsThrough({
      remember: (h, ms) => s.setFlag(`cred:${h}`, ms).then(() => undefined),
      isKnown: (h) => s.hasFlag(`cred:${h}`),
      forget: (h) => s.clearFlag(`cred:${h}`),
    });
  }
  return shared;
}

export async function closeThrottleStorage() {
  shareCredentialsThrough(null);
  await shared?.close();
  shared = null;
}

/**
 * Something done at most once per key in a period (a notice a day): claimed before it is done,
 * and given back when doing it failed. In Redis with the rate limits when it is configured (every
 * instance sees the claim), else in this process.
 */
export class Once {
  private readonly local = new Map<string, number>();

  constructor(private readonly storage?: ThrottlerStorage) {}

  /** True when the key was free and is now taken for `ttlMs`. */
  async claim(key: string, ttlMs: number): Promise<boolean> {
    if (this.storage instanceof RedisThrottlerStorage)
      return this.storage.setFlag(`once:${key}`, ttlMs, true);
    const now = Date.now();
    if ((this.local.get(key) ?? 0) > now) return false;
    if (this.local.size > 50_000)
      for (const [k, until] of this.local) if (until <= now) this.local.delete(k);
    this.local.set(key, now + ttlMs);
    return true;
  }

  async release(key: string) {
    if (this.storage instanceof RedisThrottlerStorage) await this.storage.clearFlag(`once:${key}`);
    else this.local.delete(key);
  }
}

/** A request's address as the limits count it: IPv4 as it is, IPv6 by its /64 (`ipKey`). */
export const ipOf = (req: Record<string, unknown>) => ipKey(String(req.ip ?? 'unknown'));

/**
 * Who a request counts against. Signed-in routes count per session, so a field office whose
 * interviewers share one public IP (NAT) does not share one quota; but only a session this
 * process has accepted lately (`rememberCredential`): an unknown or invented cookie counts
 * against its address, so made-up cookies get no quota of their own (L16); with Redis, a session
 * accepted on any instance counts. Public routes
 * (sign-in, respondents, links) count per address whatever cookie comes. Addresses are counted
 * as `ipKey` gives them (IPv6 by /64), so a client cannot get a new quota by picking another
 * address of its own network (L7). Each route also has a ceiling per address (the `ip`
 * throttler, `RATE_LIMIT_PER_IP`), and all routes together another (`RATE_LIMIT_PER_IP_TOTAL`,
 * `ip-limit.ts`).
 */
export async function sessionOrIp(
  req: Record<string, unknown>,
  context: ExecutionContext,
): Promise<string> {
  const ip = ipOf(req);
  const handler = context.getHandler();
  const cls = context.getClass();
  const isPublic =
    Reflect.getMetadata(IS_PUBLIC, handler) === true ||
    Reflect.getMetadata(IS_PUBLIC, cls) === true;
  if (isPublic) return ip;
  // Either name (`cookieName`): only a session accepted lately gets its own quota anyway.
  const cookies = req.cookies as Record<string, string> | undefined;
  const cookie = cookies?.[`${HOST_PREFIX}${SESSION_COOKIE}`] ?? cookies?.[SESSION_COOKIE];
  return typeof cookie === 'string' && (await isKnownAnywhere(cookie))
    ? `s:${credentialHash(cookie)}`
    : ip;
}

const FAILURES = 'auth-fail';
const FAILURE_WINDOW_MS = 60_000;

/**
 * Failed authentications per address (IPv6 by /64): session cookies that open no session and
 * API keys that are refused. Each one costs a database lookup, so past `limit` in a minute an
 * address gets 429 `TOO_MANY_REQUESTS` without one (L16). Credentials accepted lately
 * (`isKnownCredential`) are not held back. Counted in Redis with the other limits when it is
 * configured (a fixed minute shared by every instance), else in this process (a sliding minute).
 * 0 turns it off.
 */
export class AuthFailureLimit {
  private readonly local = new SlidingCounter(FAILURE_WINDOW_MS);
  /** Lookups under way per address, in this process: requests sent at once count at once. */
  private readonly inFlight = new Map<string, number>();

  constructor(
    private readonly limit: number,
    private readonly storage?: ThrottlerStorage,
  ) {}

  private get redis() {
    return this.storage instanceof RedisThrottlerStorage ? this.storage : null;
  }

  /**
   * Starts a lookup for the address: `wait` is the seconds to wait when the address is over the
   * limit (its failures, and the lookups already under way, which may all fail), else 0. Call
   * `leave` once the lookup is over, whatever its outcome.
   */
  async enter(ip: string): Promise<{ wait: number; leave: () => void }> {
    if (this.limit <= 0) return { wait: 0, leave: () => undefined };
    // Taken before anything is awaited, so requests sent together each see the ones before.
    const ahead = this.inFlight.get(ip) ?? 0;
    this.inFlight.set(ip, ahead + 1);
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      const n = (this.inFlight.get(ip) ?? 1) - 1;
      if (n > 0) this.inFlight.set(ip, n);
      else this.inFlight.delete(ip);
    };
    try {
      if (!this.redis) {
        const over = this.local.peek(ip) + ahead >= this.limit;
        return { wait: over ? FAILURE_WINDOW_MS / 1000 : 0, leave };
      }
      const r = await this.redis.peek(ip, FAILURES);
      return { wait: r.totalHits + ahead >= this.limit ? Math.max(1, r.timeToExpire) : 0, leave };
    } catch (e) {
      leave();
      throw e;
    }
  }

  /** Counts a failure of the address. */
  async fail(ip: string) {
    if (this.limit <= 0) return;
    if (this.redis) await this.redis.increment(ip, FAILURE_WINDOW_MS, this.limit, 0, FAILURES);
    else this.local.hit(ip);
  }
}

/** The answer to an address over `AuthFailureLimit`. */
export function tooManyFailures() {
  return tooManyRequests({
    statusCode: 429,
    code: 'TOO_MANY_REQUESTS',
    message: 'Too many failed sign-ins from this address; please wait a moment',
  });
}
