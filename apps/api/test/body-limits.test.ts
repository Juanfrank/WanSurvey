import http from 'node:http';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  BULK_JSON_LIMIT,
  bodyParsers,
  DEFAULT_JSON_LIMIT,
  jsonLimitFor,
  jsonTooDeep,
  LARGE_JSON_LIMIT,
  MAX_JSON_DEPTH,
  PUBLIC_JSON_LIMIT,
} from '../src/common/body-limits.js';
import { ipKey, ipRateLimit, SlidingCounter } from '../src/common/ip-limit.js';

const deep = (n: number) => '['.repeat(n) + ']'.repeat(n);
const scan = (s: string) => jsonTooDeep(Buffer.from(s, 'utf8'));

describe('the JSON depth scan', () => {
  it('lets 64 levels through and stops at 65', () => {
    expect(scan(deep(MAX_JSON_DEPTH))).toBe(false);
    expect(scan(deep(MAX_JSON_DEPTH + 1))).toBe(true);
    expect(scan('{"a":'.repeat(MAX_JSON_DEPTH) + '1' + '}'.repeat(MAX_JSON_DEPTH))).toBe(false);
    expect(scan('{"a":'.repeat(MAX_JSON_DEPTH + 1) + '1' + '}'.repeat(MAX_JSON_DEPTH + 1))).toBe(
      true,
    );
    // Arrays and objects count alike.
    expect(scan('[{'.repeat(33) + '}]'.repeat(33))).toBe(true);
  });

  it('counts depth, not the number of brackets', () => {
    expect(scan(`[${Array.from({ length: 10_000 }, () => '[[1]]').join(',')}]`)).toBe(false);
  });

  it('ignores brackets inside strings, escaped quotes included', () => {
    expect(scan(JSON.stringify({ text: '['.repeat(500) }))).toBe(false);
    expect(scan(JSON.stringify({ text: `"\\${'{'.repeat(500)}\\"` }))).toBe(false);
    expect(scan(JSON.stringify(['a\\', '['.repeat(100)]))).toBe(false);
    // An escaped quote does not end the string; a real one does.
    expect(scan(`["\\"${'['.repeat(100)}"]`)).toBe(false);
    expect(scan(`["\\\\"${'['.repeat(100)}`)).toBe(true);
    expect(scan(JSON.stringify({ 'é—"[': 'ñ[[[{{{' }))).toBe(false);
  });

  it('scans a 5 MB body quickly', () => {
    // Made before the clock starts: only the scan is timed.
    const body = Buffer.from(deep(2_500_000));
    const flat = Buffer.from(JSON.stringify(Array.from({ length: 400_000 }, (_, i) => `v${i}`)));
    const began = performance.now();
    expect(jsonTooDeep(body)).toBe(true);
    expect(jsonTooDeep(flat)).toBe(false);
    expect(performance.now() - began).toBeLessThan(200 * Number(process.env.TIMING_FACTOR ?? 1));
  });
});

describe('the JSON size by route', () => {
  const P = '/api/v1/projects/7f0c1a5e-0000-4000-8000-000000000001';
  it('allows 5 MB for questionnaires, library entries, syncs, registry loads and coding', () => {
    for (const [m, p] of [
      ['PUT', `${P}/questionnaires/q1/draft`],
      ['POST', `${P}/questionnaires`],
      ['POST', '/api/v1/library'],
      ['POST', '/api/v1/interviews/sync'],
      ['POST', '/api/v1/interviews/sync/'],
      ['POST', '/api/v1/public/s/tok-en_1/sync'],
      ['POST', `${P}/coding/q7/assign`],
      ['POST', '/api/v1/registry/no-contact/import'],
      ['POST', '/api/v1/registry/participations/import'],
    ])
      expect(jsonLimitFor(m!, p!), `${m} ${p}`).toBe(LARGE_JSON_LIMIT);
  });

  it('allows 2 MB for submissions, case lists, coding and an import mapping', () => {
    for (const [m, p] of [
      ['POST', '/api/v1/interviews/abc/submit'],
      ['POST', '/api/v1/public/s/tok/submit'],
      ['PUT', `${P}/coding/q7/codes`],
      ['POST', `${P}/cases/assign`],
      ['POST', `${P}/cases/distribute`],
      ['POST', `${P}/cases/distribute/preview`],
      ['POST', `${P}/assignments/apply`],
      ['PUT', `${P}/imports/i1/mapping`],
    ])
      expect(jsonLimitFor(m!, p!), `${m} ${p}`).toBe(BULK_JSON_LIMIT);
  });

  it('gives public routes 512 kB and everything else 100 kB', () => {
    expect(jsonLimitFor('POST', '/api/v1/public/o/slug/start')).toBe(PUBLIC_JSON_LIMIT);
    expect(jsonLimitFor('POST', '/api/v1/webhooks/mail')).toBe(PUBLIC_JSON_LIMIT);
    for (const [m, p] of [
      ['POST', '/api/v1/auth/login'],
      ['POST', '/api/v1/anything/at/all'],
      ['POST', '/'],
      // The method matters, and so does the case of the path (routing is case-sensitive).
      ['POST', `${P}/questionnaires/q1/draft`],
      ['PUT', '/api/v1/interviews/sync'],
      ['POST', '/API/V1/interviews/sync'],
      ['POST', '/api/v1/interviews/sync/extra'],
      ['POST', `${P}/questionnaires/q1/publish`],
      ['POST', '/api/v1/Public/s/tok/sync'],
    ])
      expect(jsonLimitFor(m!, p!), `${m} ${p}`).toBe(DEFAULT_JSON_LIMIT);
  });
});

describe('the body parsers', () => {
  const app = express();
  app.use(bodyParsers());
  app.use((req, res) => res.json({ body: req.body ?? null }));

  it('reads JSON and forms within their limits', async () => {
    const res = await request(app)
      .post('/api/v1/x')
      .send({ a: [1, { b: 'c' }] });
    expect(res.status).toBe(200);
    expect(res.body.body).toEqual({ a: [1, { b: 'c' }] });
    const form = await request(app).post('/api/v1/x').type('form').send('a=1&b=2');
    expect(form.body.body).toEqual({ a: '1', b: '2' });
  });

  it('refuses a body over its route’s limit with 413 PAYLOAD_TOO_LARGE', async () => {
    const big = JSON.stringify({ text: 'x'.repeat(DEFAULT_JSON_LIMIT) });
    const res = await request(app)
      .post('/api/v1/x')
      .set('content-type', 'application/json')
      .send(big);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
    const sync = await request(app)
      .post('/api/v1/interviews/sync')
      .set('content-type', 'application/json')
      .send(big);
    expect(sync.status).toBe(200);
    const form = await request(app)
      .post('/api/v1/x')
      .type('form')
      .send(`a=${'x'.repeat(DEFAULT_JSON_LIMIT)}`);
    expect(form.status).toBe(413);
  });

  it('refuses a body that grows past its limit without a Content-Length', async () => {
    const server = app.listen(0);
    try {
      const port = (server.address() as { port: number }).port;
      const res = await new Promise<{ status: number; body: string }>((ok, fail) => {
        const req = http.request(
          {
            port,
            method: 'POST',
            path: '/api/v1/x',
            headers: { 'content-type': 'application/json' },
          },
          (r) => {
            let body = '';
            r.on('data', (c: Buffer) => (body += c.toString()));
            r.on('end', () => ok({ status: r.statusCode!, body }));
          },
        );
        req.on('error', fail);
        for (let i = 0; i < 20; i++) req.write('"' + 'x'.repeat(10_000) + '",');
        req.end('1]');
      });
      expect(res.status).toBe(413);
      expect(JSON.parse(res.body).code).toBe('PAYLOAD_TOO_LARGE');
    } finally {
      server.close();
    }
  });

  it('refuses JSON nested deeper than 64 with 400 JSON_TOO_DEEP, before parsing it', async () => {
    const res = await request(app)
      .post('/api/v1/interviews/sync')
      .set('content-type', 'application/json')
      .send(deep(1_000_000));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ statusCode: 400, code: 'JSON_TOO_DEEP' });
    const ok = await request(app)
      .post('/api/v1/x')
      .set('content-type', 'application/json')
      .send(deep(MAX_JSON_DEPTH));
    expect(ok.status).toBe(200);
  });

  it('answers malformed JSON and other charsets with a code', async () => {
    const bad = await request(app)
      .post('/api/v1/x')
      .set('content-type', 'application/json')
      .send('{"a":');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_BODY');
    const utf16 = await request(app)
      .post('/api/v1/x')
      .set('content-type', 'application/json; charset=utf-16')
      .send(Buffer.from('{"a":1}', 'utf16le'));
    expect(utf16.status).toBe(415);
    expect(utf16.body.code).toBe('UNSUPPORTED_ENCODING');
  });

  it('leaves files and other types to their routes', async () => {
    const res = await request(app)
      .put('/api/v1/interviews/i/audio/1')
      .set('content-type', 'audio/webm')
      .send(Buffer.alloc(DEFAULT_JSON_LIMIT * 3));
    expect(res.status).toBe(200);
    expect(res.body.body).toBeNull();
  });
});

describe('the ceiling per address', () => {
  it('groups IPv6 by /64 and leaves IPv4 alone', () => {
    expect(ipKey('203.0.113.7')).toBe('203.0.113.7');
    expect(ipKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
    expect(ipKey('2001:db8::5')).toBe('2001:db8:0:0::/64');
    expect(ipKey('::1')).toBe('0:0:0:0::/64');
    expect(ipKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(ipKey('64:ff9b::192.0.2.33')).toBe('64:ff9b:0:0::/64');
    // IPv4 written as IPv6, dotted or in hex: the IPv4 address.
    expect(ipKey('::ffff:192.0.2.33')).toBe('192.0.2.33');
    expect(ipKey('::ffff:c000:221')).toBe('192.0.2.33');
    expect(ipKey('::ffff:c000:222')).toBe('192.0.2.34');
  });

  it('counts over a sliding minute', () => {
    const c = new SlidingCounter(60_000);
    const t0 = 1_000_000;
    for (let i = 0; i < 100; i++) c.hit('a', t0);
    expect(c.hit('a', t0 + 59_000)).toBe(102 - 1);
    // Half-way into the next minute, half of the last one still counts.
    expect(c.hit('a', t0 + 90_000)).toBe(Math.floor(101 * 0.5) + 1);
    // Two minutes on, nothing of it.
    expect(c.hit('a', t0 + 200_000)).toBe(1);
    expect(c.hit('b', t0 + 200_000)).toBe(1);
  });

  it('keeps a bounded number of addresses', () => {
    const c = new SlidingCounter(60_000, 1000);
    c.hit('busy', 1000);
    for (let i = 0; i < 5000; i++) {
      c.hit(`k${i}`, 1000 + i);
      // An address that keeps sending is never the one dropped.
      expect(c.hit('busy', 1000 + i)).toBe(i + 2);
    }
    expect(c.size).toBeLessThanOrEqual(1000);
  });

  it('answers 429 with Retry-After past the limit, and never on /health', async () => {
    const app = express();
    app.use(ipRateLimit(3));
    app.use((_req, res) => res.json({ ok: true }));
    for (let i = 0; i < 3; i++) await request(app).get('/api/v1/x').expect(200);
    const res = await request(app).post('/api/v1/y');
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    await request(app).get('/health').expect(200);
    await request(app).get('/health/').expect(200);
    const off = express();
    off.use(ipRateLimit(0));
    off.use((_req, res) => res.json({ ok: true }));
    for (let i = 0; i < 5; i++) await request(off).get('/api/v1/x').expect(200);
  });
});
