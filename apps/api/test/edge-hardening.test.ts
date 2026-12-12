import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadShedding } from '../src/common/load-shed.js';
import { ownerAsAppUser } from '../src/setup/diagnose.js';

describe('load shedding', () => {
  /** An app whose answers wait until released, with room for one request at a time. */
  function busyApp() {
    const shed = loadShedding(1);
    const waiting: (() => void)[] = [];
    const app = express();
    app.use(shed);
    app.use((_req, res) => {
      waiting.push(() => res.json({ ok: true }));
    });
    const server = app.listen(0);
    return { server, shed, waiting };
  }

  it('exempts the live stream by its route, not by an Accept header', async () => {
    const { server, shed, waiting } = busyApp();
    try {
      const held = request(server)
        .get('/api/v1/projects/p1/interviews')
        .then((r) => r.status);
      await expect.poll(() => shed.inFlight()).toBe(1);
      // The process is full: an event-stream Accept header no longer walks past the limit.
      const sneaky = await request(server)
        .post('/api/v1/projects/p1/exports')
        .set('accept', 'text/event-stream');
      expect(sneaky.status).toBe(503);
      expect(sneaky.body.code).toBe('BUSY');
      // The live dashboard's stream still opens (long-lived, not counted).
      const live = request(server)
        .get('/api/v1/projects/p1/live')
        .then((r) => r.status);
      await expect.poll(() => waiting.length).toBe(2);
      expect(shed.inFlight()).toBe(1);
      for (const w of waiting) w();
      expect(await held).toBe(200);
      expect(await live).toBe(200);
    } finally {
      server.close();
    }
  });

  it('refuses on the integration API as problem details (RFC 9457)', async () => {
    const { server, shed, waiting } = busyApp();
    try {
      const held = request(server).get('/api/v1/ext/v1/projects');
      const done = held.then((r) => r.status);
      await expect.poll(() => shed.inFlight()).toBe(1);
      const refused = await request(server).get('/api/v1/ext/v1/projects');
      expect(refused.status).toBe(503);
      expect(refused.headers['content-type']).toBe('application/problem+json; charset=utf-8');
      expect(refused.headers['retry-after']).toBe('2');
      expect(refused.body).toEqual({
        type: 'about:blank',
        title: 'Service Unavailable',
        status: 503,
        detail: 'The server is busy; please try again in a moment',
        statusCode: 503,
        code: 'BUSY',
        message: 'The server is busy; please try again in a moment',
      });
      // The app's own routes keep their JSON.
      const app = await request(server).get('/api/v1/projects');
      expect(app.headers['content-type']).toMatch(/^application\/json/);
      expect(app.body).toEqual({
        statusCode: 503,
        code: 'BUSY',
        message: 'The server is busy; please try again in a moment',
      });
      for (const w of waiting) w();
      expect(await done).toBe(200);
    } finally {
      server.close();
    }
  });
});

describe('nginx in front of the API', () => {
  it('passes the client address on from every location that reaches the API', () => {
    const conf = readFileSync(
      join(import.meta.dirname, '../../../infra/nginx/templates/default.conf.template'),
      'utf8',
    );
    const locations = conf.split(/\n\s*location /).slice(1);
    const proxied = locations.filter((l) => l.includes('proxy_pass'));
    expect(proxied.length).toBeGreaterThanOrEqual(5);
    for (const l of proxied)
      // Without it, a client's own X-Forwarded-For reached the API unchanged (HEALTH_ALLOWED_IPS).
      expect(l, l.split('\n')[0]).toContain(
        'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
      );
  });
});

describe('the application’s database user', () => {
  it('must not be the owner', () => {
    expect(ownerAsAppUser({ user: 'wansurvey_app', sysadmin: false, dbOwner: false })).toBeNull();
    expect(ownerAsAppUser({ user: 'dbo', sysadmin: true, dbOwner: true })).toMatch(
      /signs in as the database's owner \(the user dbo is dbo, is a sysadmin, is a member of db_owner\)/,
    );
    expect(ownerAsAppUser({ user: 'app', sysadmin: false, dbOwner: true })).toMatch(
      /is a member of db_owner/,
    );
  });
});
