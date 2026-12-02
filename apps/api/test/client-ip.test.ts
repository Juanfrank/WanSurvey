import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { bareClientIp } from '../src/common/health-access.js';

/** What the app sees as the client's address behind one proxy (App Service), as `req.ip`. */
async function seen(forwarded: string) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(bareClientIp());
  app.get('/', (req, res) => res.send(req.ip));
  return (await request(app).get('/').set('X-Forwarded-For', forwarded)).text;
}

describe('the client address', () => {
  it('drops the port App Service adds (a new one per connection), so limits count per client', async () => {
    expect(await seen('203.0.113.5:51234')).toBe('203.0.113.5');
    expect(await seen('203.0.113.5:61000')).toBe('203.0.113.5');
    expect(await seen('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(await seen('2001:db8::1')).toBe('2001:db8::1');
    expect(await seen('203.0.113.5')).toBe('203.0.113.5');
  });

  it('takes only the hop the proxy added, not what the client wrote before it', async () => {
    expect(await seen('10.0.0.1, 203.0.113.5:51234')).toBe('203.0.113.5');
  });
});
