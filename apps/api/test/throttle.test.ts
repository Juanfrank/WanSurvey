import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { Public } from '../src/common/auth-context.js';
import { SESSION_COOKIE } from '../src/common/cookies.js';
import { SlidingCounter } from '../src/common/ip-limit.js';
import {
  credentialHash,
  forgetCredential,
  isKnownAnywhere,
  isKnownCredential,
  rememberCredential,
} from '../src/common/known-credentials.js';
import {
  AuthFailureLimit,
  closeThrottleStorage,
  ipOf,
  Once,
  RedisThrottlerStorage,
  sessionOrIp,
  throttleStorage,
} from '../src/common/throttle.js';

const url = process.env.TEST_REDIS_URL;
if (process.env.REQUIRE_REDIS === '1' && !url) throw new Error('TEST_REDIS_URL is required');

class Routes {
  @Public()
  login() {}
  me() {}
}
const ctx = (handler: () => void) =>
  ({ getHandler: () => handler, getClass: () => Routes }) as unknown as ExecutionContext;

describe('who a request counts against', async () => {
  it('signed-in routes count per session; public ones per IP, whatever cookie is sent', async () => {
    const a = { ip: '203.0.113.7', cookies: { [SESSION_COOKIE]: 'tenant.token-a' } };
    const b = { ip: '203.0.113.7', cookies: { [SESSION_COOKIE]: 'tenant.token-b' } };
    rememberCredential('tenant.token-a');
    rememberCredential('tenant.token-b');
    const me = ctx(Routes.prototype.me);
    // Two interviewers behind one office address: two counters.
    expect(await sessionOrIp(a, me)).not.toBe(await sessionOrIp(b, me));
    expect(await sessionOrIp(a, me)).toMatch(/^s:/);
    expect(await sessionOrIp(a, me)).not.toContain('token-a');
    // Sign-in: by address, so inventing cookies does not reset the limit.
    const login = ctx(Routes.prototype.login);
    expect(await sessionOrIp(a, login)).toBe('203.0.113.7');
    expect(await sessionOrIp(b, login)).toBe('203.0.113.7');
    expect(await sessionOrIp({ ip: '198.51.100.1' }, me)).toBe('198.51.100.1');
  });

  it('counts a cookie not accepted lately against its address (L16)', async () => {
    const me = ctx(Routes.prototype.me);
    const made = (n: number) => ({
      ip: '203.0.113.9',
      cookies: { [SESSION_COOKIE]: `t.made-${n}` },
    });
    expect(await sessionOrIp(made(1), me)).toBe('203.0.113.9');
    expect(await sessionOrIp(made(2), me)).toBe('203.0.113.9');
    rememberCredential('t.made-1');
    expect(await sessionOrIp(made(1), me)).toMatch(/^s:/);
    // Refused once (signed out, expired): back to its address.
    forgetCredential('t.made-1');
    expect(await sessionOrIp(made(1), me)).toBe('203.0.113.9');
  });

  it('counts IPv6 by its /64 on every route (L7)', async () => {
    const me = ctx(Routes.prototype.me);
    const login = ctx(Routes.prototype.login);
    const one = { ip: '2001:db8:7:8::1' };
    const two = { ip: '2001:db8:7:8:ffff:1:2:3' };
    expect(await sessionOrIp(one, login)).toBe('2001:db8:7:8::/64');
    expect(await sessionOrIp(two, login)).toBe(await sessionOrIp(one, login));
    expect(await sessionOrIp(two, me)).toBe('2001:db8:7:8::/64');
    expect(await sessionOrIp({ ip: '2001:db8:7:9::1' }, login)).not.toBe(
      await sessionOrIp(one, login),
    );
    // An IPv4 address written as IPv6 is that IPv4 address; the per-route ceiling counts alike.
    expect(await sessionOrIp({ ip: '::ffff:203.0.113.7' }, login)).toBe('203.0.113.7');
    expect(ipOf(two)).toBe('2001:db8:7:8::/64');
    expect(ipOf({})).toBe('unknown');
  });
});

describe('credentials accepted lately', () => {
  it('are remembered for a while, by hash', () => {
    const now = Date.now();
    rememberCredential('t.remembered', now);
    expect(isKnownCredential('t.remembered', now + 60_000)).toBe(true);
    expect(isKnownCredential('t.remembered', now + 16 * 60_000)).toBe(false);
    expect(isKnownCredential('t.other', now)).toBe(false);
  });
});

describe('failed authentications per address', () => {
  const waitOf = async (limit: AuthFailureLimit, ip: string) => {
    const entry = await limit.enter(ip);
    entry.leave();
    return entry.wait;
  };

  it('hold an address back past the limit, without counting the check itself', async () => {
    const limit = new AuthFailureLimit(3);
    expect(await waitOf(limit, '203.0.113.20')).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(await waitOf(limit, '203.0.113.20')).toBe(0);
      await limit.fail('203.0.113.20');
    }
    expect(await waitOf(limit, '203.0.113.20')).toBeGreaterThan(0);
    expect(await waitOf(limit, '203.0.113.21')).toBe(0);
    // 0 turns it off.
    const off = new AuthFailureLimit(0);
    for (let i = 0; i < 5; i++) await off.fail('203.0.113.20');
    expect(await waitOf(off, '203.0.113.20')).toBe(0);
  });

  it('count lookups under way, so requests sent together cannot all get through', async () => {
    const limit = new AuthFailureLimit(3);
    const entries = await Promise.all(Array.from({ length: 5 }, () => limit.enter('203.0.113.30')));
    expect(entries.map((e) => e.wait > 0)).toEqual([false, false, false, true, true]);
    for (const e of entries) {
      e.leave();
      e.leave(); // once is enough
    }
    expect(await waitOf(limit, '203.0.113.30')).toBe(0);
  });

  it('count through the rate-limit storage, here when Redis cannot answer', async () => {
    const down = new RedisThrottlerStorage('redis://127.0.0.1:1');
    const limit = new AuthFailureLimit(2, down);
    await limit.fail('198.51.100.20');
    expect(await waitOf(limit, '198.51.100.20')).toBe(0);
    await limit.fail('198.51.100.20');
    expect(await waitOf(limit, '198.51.100.20')).toBeGreaterThan(0);
    expect(await down.peek('198.51.100.20', 'auth-fail')).toMatchObject({ totalHits: 2 });
    await down.close();
  });

  it('a sliding counter can be read without counting', () => {
    const c = new SlidingCounter(60_000);
    const t0 = 1_000_000;
    expect(c.peek('a', t0)).toBe(0);
    c.hit('a', t0);
    c.hit('a', t0 + 1);
    expect(c.peek('a', t0 + 2)).toBe(2);
    expect(c.peek('a', t0 + 2)).toBe(2);
    // Half a window later, half of the last one still counts.
    expect(c.peek('a', t0 + 90_000)).toBe(1);
    expect(c.peek('a', t0 + 130_000)).toBe(0);
  });
});

describe('something done once in a while', () => {
  it('is claimed once, and can be given back', async () => {
    for (const once of [new Once(), new Once(new RedisThrottlerStorage('redis://127.0.0.1:1'))]) {
      expect(await once.claim('lock-notice:u1', 60_000)).toBe(true);
      expect(await once.claim('lock-notice:u1', 60_000)).toBe(false);
      expect(await once.claim('lock-notice:u2', 60_000)).toBe(true);
      await once.release('lock-notice:u1');
      expect(await once.claim('lock-notice:u1', 60_000)).toBe(true);
    }
  });
});

describe.skipIf(!url)('rate-limit counters in Redis', () => {
  it('are shared by every instance and block over the limit', async () => {
    const one = new RedisThrottlerStorage(url!);
    const two = new RedisThrottlerStorage(url!);
    const key = `test-${Date.now()}-${Math.random()}`;
    try {
      const a = await one.increment(key, 60_000, 3, 60_000, 'default');
      const b = await two.increment(key, 60_000, 3, 60_000, 'default');
      const c = await one.increment(key, 60_000, 3, 60_000, 'default');
      expect([a.totalHits, b.totalHits, c.totalHits]).toEqual([1, 2, 3]);
      expect(c.isBlocked).toBe(false);
      const d = await two.increment(key, 60_000, 3, 60_000, 'default');
      expect(d).toMatchObject({ totalHits: 4, isBlocked: true });
      expect(d.timeToBlockExpire).toBeGreaterThan(0);
      expect(d.timeToExpire).toBeLessThanOrEqual(60);
      // Read without counting.
      expect(await one.peek(key, 'default')).toMatchObject({ totalHits: 4 });
      expect(await two.peek(key, 'default')).toMatchObject({ totalHits: 4 });
      expect(await one.peek(`${key}-none`, 'default')).toEqual({ totalHits: 0, timeToExpire: 0 });
    } finally {
      await one.close();
      await two.close();
    }
  });
});

describe('rate limits without Redis', () => {
  it('still hold, counted by this instance, when Redis cannot answer', async () => {
    const down = new RedisThrottlerStorage('redis://127.0.0.1:1');
    const hit = () => down.increment('login:203.0.113.7', 60_000, 2, 60_000, 'default');
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await hit()).toMatchObject({ totalHits: 2, isBlocked: false });
    // Over the limit: blocked, as Redis would have done.
    expect(await hit()).toMatchObject({ totalHits: 3, isBlocked: true });
    expect((await hit()).timeToBlockExpire).toBeGreaterThan(50);
    // Another address has its own count.
    expect(await down.increment('login:198.51.100.1', 60_000, 2, 60_000, 'default')).toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
    await down.close();
  });
});

describe.skipIf(!url)('with Redis, every instance', () => {
  it('knows the sessions another accepted, and sees a claim once', async () => {
    throttleStorage(url);
    const other = new RedisThrottlerStorage(url!);
    try {
      const cookie = `t.shared-${Date.now()}-${Math.random()}`;
      expect(await isKnownAnywhere(cookie)).toBe(false);
      rememberCredential(cookie);
      // Written in the background.
      await new Promise((r) => setTimeout(r, 50));
      expect(await other.hasFlag(`cred:${credentialHash(cookie)}`)).toBe(true);
      forgetCredential(cookie);
      await new Promise((r) => setTimeout(r, 50));
      expect(await isKnownAnywhere(cookie)).toBe(false);
      const key = `notice-${Date.now()}-${Math.random()}`;
      expect(await new Once(other).claim(key, 60_000)).toBe(true);
      expect(await new Once(throttleStorage(url)).claim(key, 60_000)).toBe(false);
    } finally {
      await other.close();
      await closeThrottleStorage();
    }
  });
});
