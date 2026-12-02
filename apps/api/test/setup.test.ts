import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, ownerFailure, type Diagnosis } from '../src/setup/diagnose.js';
import { CHECK_INTERVAL_MS, throttledCheck } from '../src/setup/setup-app.js';
import { setupPlan, setupRequired, SetupModule, SetupRequest } from '../src/setup/setup.js';

const body = {
  server: 'sql.example.org',
  database: 'mi_base',
  schema: 'survey',
  appUser: 'survey_rw',
  readonlyUser: 'survey_ro',
};

describe('the installation wizard', () => {
  it('is on only while DATABASE_URL is missing', () => {
    expect(setupRequired({})).toBe(true);
    expect(setupRequired({ DATABASE_URL: '  ' })).toBe(true);
    expect(setupRequired({ DATABASE_URL: 'mssql://u:p@h/d' })).toBe(false);
  });

  it('answers two scripts and the settings, with no password in any of them', () => {
    const plan = setupPlan(SetupRequest.parse(body));
    expect(plan.tables).toContain('CREATE SCHEMA [survey]');
    expect(plan.tables).not.toContain('CREATE USER');
    expect(plan.users).toContain('DECLARE @AppPassword nvarchar(4000)');
    // A server login and its user on SQL Server, a contained user on Azure SQL Database.
    expect(plan.users).toContain("@u = N'survey_rw', @pw = @AppPassword, @schema = N'survey'");
    expect(plan.users).toContain("N''CREATE LOGIN ''");
    expect(plan.users).toContain('ALTER ANY LOGIN');
    expect(plan.users).not.toMatch(/CONTAINMENT|sp_configure/);
    expect(plan.users).not.toMatch(/^GO\s*$/m);
    expect(plan.users).toContain("N'' TO [survey_ro]");
    expect(plan.users).toContain('DENY INSERT, UPDATE, DELETE, EXECUTE, ALTER ON SCHEMA::');
    expect(plan.passwordVariables).toEqual(['AppPassword', 'ReaderPassword']);
    // The migrations are left out; none is newer than the baseline, so there is no third script.
    expect(plan.migrations).toBeNull();
    expect(plan.pendingMigrations).toEqual([]);
    expect(plan.tables).toContain('baseline');
    const urls = plan.settings.filter((s) => s.secret).map((s) => s.value);
    expect(urls).toHaveLength(3);
    for (const u of urls) expect(u).toContain(':<password>@sql.example.org/mi_base');
    expect(plan.settings.find((s) => s.name === 'DATABASE_SCHEMA')!.value).toBe('survey');
  });

  it('takes the port with the address, and only when it is not the default', () => {
    const url = (server: string) =>
      setupPlan(SetupRequest.parse({ ...body, server })).settings.find(
        (s) => s.name === 'DATABASE_URL',
      )!.value;
    expect(url('sql.example.org')).toBe(
      'mssql://survey_rw:<password>@sql.example.org/mi_base?encrypt=true',
    );
    expect(url('sql.example.org:1434')).toBe(
      'mssql://survey_rw:<password>@sql.example.org:1434/mi_base?encrypt=true',
    );
    // The way SQL Server tools write it.
    expect(url('sql.example.org,1434')).toBe(
      'mssql://survey_rw:<password>@sql.example.org:1434/mi_base?encrypt=true',
    );
    for (const bad of [
      'sql.example.org:0',
      'sql.example.org:70000',
      'sql.example.org:',
      'x y',
      'a:1:2',
    ])
      expect(SetupRequest.safeParse({ ...body, server: bad }).success, bad).toBe(false);
  });

  it('checks the users instead of making them when the DBA makes them', () => {
    const plan = setupPlan(SetupRequest.parse({ ...body, usersByDba: true }));
    expect(plan.users).not.toContain('CREATE USER');
    expect(plan.passwordVariables).toEqual([]);
    expect(plan.settings.some((s) => s.name === 'DATABASE_MANAGE_USERS')).toBe(true);
  });

  it('refuses names that are not safe, and a reader that is the application user', () => {
    expect(SetupRequest.safeParse({ ...body, schema: 'a]; DROP' }).success).toBe(false);
    expect(SetupRequest.safeParse({ ...body, server: 'x y' }).success).toBe(false);
    expect(() => setupPlan(SetupRequest.parse({ ...body, readonlyUser: 'SURVEY_RW' }))).toThrow();
  });

  it('tells what went wrong with the database from the driver’s error', () => {
    expect(classify({ code: 'ELOGIN', message: 'Login failed for user x' })).toBe('login_failed');
    expect(classify({ originalError: { number: 18456 } })).toBe('login_failed');
    expect(classify({ number: 208, message: 'Invalid object name' })).toBe('not_visible');
    expect(classify({ originalError: { number: 229 } })).toBe('not_visible');
    expect(classify({ code: 'ESOCKET', message: 'Failed to connect to h:1433' })).toBe(
      'unreachable',
    );
    expect(classify({ code: 'ETIMEOUT' })).toBe('unreachable');
    expect(classify(new Error('something else'))).toBe('other');
  });

  it('says where the installation stands when the owner’s migrations fail', () => {
    const steps = (e: unknown) =>
      ownerFailure(e).steps.map((s) => `${s.id}:${s.state}${s.reason ? `(${s.reason})` : ''}`);
    expect(steps({ code: 'ESOCKET', message: 'Failed to connect' })).toEqual([
      'server:pending(unreachable)',
      'migrations:blocked',
      'login:blocked',
      'tables:blocked',
    ]);
    expect(steps({ code: 'ELOGIN', message: 'Login failed for user sa' })).toEqual([
      'server:ok',
      'migrations:pending(owner_login_failed)',
      'login:blocked',
      'tables:blocked',
    ]);
    expect(steps(new Error('Incorrect syntax near x'))[1]).toBe(
      'migrations:pending(migration_failed)',
    );
    expect(ownerFailure(new Error('x')).ready).toBe(false);
  });

  it('looks again for a request at most every ten seconds, and shares a look under way', async () => {
    let looks = 0;
    let clock = 1_000_000;
    let last: Diagnosis | null = null;
    let release: () => void = () => undefined;
    const check = () =>
      new Promise<Diagnosis>((ok) => {
        looks++;
        release = () => ok((last = { ready: false, steps: [] }));
      });
    let busy: Promise<Diagnosis> | null = null;
    // As startSetup's check: a look under way is shared.
    const coalesced = () => (busy ??= check().finally(() => (busy = null)));
    const { look, asked } = throttledCheck(
      coalesced,
      () => last,
      CHECK_INTERVAL_MS,
      () => clock,
    );
    // Nothing known yet: a request looks.
    const first = asked();
    const second = asked();
    release();
    await Promise.all([first, second]);
    expect(looks).toBe(1);
    // Within ten seconds requests get the last answer, however many come.
    clock += 5_000;
    for (let i = 0; i < 50; i++) expect(await asked()).toBe(last);
    expect(looks).toBe(1);
    // Afterwards a request looks again.
    clock += 5_000;
    const third = asked();
    release();
    await third;
    expect(looks).toBe(2);
    // The timer's own look always looks, and counts for the requests.
    const timer = look();
    release();
    await timer;
    expect(looks).toBe(3);
    expect(await asked()).toBe(last);
    expect(looks).toBe(3);
  });

  describe('over HTTP', () => {
    let app: INestApplication;
    beforeAll(async () => {
      app = await NestFactory.create(SetupModule, { logger: false });
      app.setGlobalPrefix('api/v1', { exclude: ['health'] });
      await app.init();
    });
    afterAll(() => app.close());

    it('serves the status and the scripts, and rejects a bad request', async () => {
      const http = app.getHttpServer();
      const status = (await request(http).get('/api/v1/setup/status')).body;
      expect(status.setup).toBe(true);
      expect(status.mode).toBe('missing');
      expect(status.diagnosis).toBeNull();
      expect((await request(http).post('/api/v1/setup/check')).body.diagnosis).toBeNull();
      expect((await request(http).get('/health')).body.status).toBe('setup');
      const ok = await request(http).post('/api/v1/setup/scripts').send(body);
      expect(ok.status).toBe(201);
      expect(ok.body.tables).toContain('survey.__migrations');
      expect((await request(http).post('/api/v1/setup/scripts').send({})).status).toBe(400);
    });
  });
});
