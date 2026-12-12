import 'reflect-metadata';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Controller,
  Get,
  type INestApplication,
  Module,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Tarn from 'tarn';
import { PoolBusyError } from '../src/db/mssql/connection.js';
import { tooManyRequests } from '../src/common/errors.js';
import { busy } from '../src/db/mssql/database.js';
import { telemetry } from '../src/observability/app-insights.js';
import { ReportingFilter } from '../src/observability/reporting-filter.js';

@Controller()
class BoomController {
  @Get('boom/:id')
  boom(): never {
    throw new Error('Could not write to ana@x.org (phone 8095550123)');
  }
  @Get('missing')
  missing(): never {
    throw new NotFoundException('No such case');
  }
  @Get('unavailable')
  unavailable(): never {
    throw new ServiceUnavailableException('Database down');
  }
  @Get('pool-busy')
  poolBusy(): never {
    throw new PoolBusyError(new Tarn.TimeoutError('operation timed out for an unknown reason'));
  }
  @Get('tarn-timeout')
  tarnTimeout(): never {
    // As a library that wraps the pool's error would give it.
    throw new Error('Query failed', {
      cause: new Tarn.TimeoutError('operation timed out for an unknown reason'),
    });
  }
  @Get('lock-busy')
  lockBusy(): never {
    throw busy();
  }
  @Get('rate-limited')
  rateLimited(): never {
    throw tooManyRequests({ code: 'RATE_LIMITED', message: 'Too many', retryAfter: 37 });
  }
  @Get('throttled')
  throttled(): never {
    throw tooManyRequests({ code: 'RATE_LIMITED', message: 'Too many' });
  }
}

/** As the integration API's routes are reached (`/api/v1/ext/v1/...`). */
@Controller('api/v1/ext/v1')
class ExtBoomController {
  @Get('boom')
  boom(): never {
    throw new Error('Could not write');
  }
  @Get('missing')
  missing(): never {
    throw new NotFoundException({ code: 'NOT_FOUND', message: 'Project not found' });
  }
  @Get('rate-limited')
  rateLimited(): never {
    throw tooManyRequests({ code: 'RATE_LIMITED', message: 'Too many', retryAfter: 37 });
  }
  @Get('lock-busy')
  lockBusy(): never {
    throw busy();
  }
}

@Module({ controllers: [BoomController, ExtBoomController] })
class BoomModule {}

interface Sent {
  data: {
    baseType: string;
    baseData: {
      exceptions?: { message: string }[];
      properties?: Record<string, string>;
      name?: string;
    };
  };
}

describe('the server-side failures go to the error reporting', () => {
  let app: INestApplication;
  let ingestion: Server;
  const sent: Sent[] = [];

  beforeAll(async () => {
    ingestion = createServer((req, res) => {
      let text = '';
      req.on('data', (c: Buffer) => (text += c.toString()));
      req.on('end', () => {
        sent.push(...(JSON.parse(text) as Sent[]));
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((ok) => ingestion.listen(0, '127.0.0.1', ok));
    const port = (ingestion.address() as AddressInfo).port;
    telemetry.init({
      connectionString: `InstrumentationKey=01234567-89ab-4def-8123-456789abcdef;IngestionEndpoint=http://127.0.0.1:${port}/`,
      role: 'wansurvey-api',
      version: 'test',
      intervalMs: 0,
    });
    app = await NestFactory.create(BoomModule, { logger: false });
    app.useGlobalFilters(new ReportingFilter(app.get(HttpAdapterHost).httpAdapter));
    await app.init();
  });
  afterAll(async () => {
    telemetry.stop();
    await app.close();
    ingestion.close();
  });

  it('reports an error nobody handled and a 5xx, cleaned, and not a 4xx; the answers do not change', async () => {
    const http = app.getHttpServer();
    expect((await request(http).get('/boom/42?phone=8095550123')).status).toBe(500);
    expect((await request(http).get('/missing')).status).toBe(404);
    expect((await request(http).get('/unavailable')).status).toBe(503);
    await telemetry.flush();
    const messages = sent.map((s) => s.data.baseData.exceptions?.[0]?.message);
    expect(messages).toEqual(['Could not write to [email] (phone [number])', 'Database down']);
    const props = sent.map((s) => s.data.baseData.properties);
    // The route pattern, not the address: no id, no query string.
    expect(props[0]).toEqual({ method: 'GET', route: '/boom/:id', status: '500' });
    expect(props[1]).toMatchObject({ route: '/unavailable', status: '503' });
    expect(JSON.stringify(sent)).not.toMatch(/ana@x\.org|8095550123|phone=/);
  });

  it('answers a pool that gave no connection in time, and a lock waited for too long, as 503 BUSY with Retry-After, not reported', async () => {
    const http = app.getHttpServer();
    await telemetry.flush();
    const before = sent.length;
    for (const path of ['/pool-busy', '/tarn-timeout', '/lock-busy']) {
      const res = await request(http).get(path);
      expect(res.status, path).toBe(503);
      expect(res.headers['retry-after'], path).toBe('2');
      expect(res.body, path).toMatchObject({ code: 'BUSY' });
    }
    await telemetry.flush();
    expect(sent.length).toBe(before);
  });

  it('says in Retry-After when a 429 that knows it may try again, and nothing when it does not', async () => {
    const http = app.getHttpServer();
    const limited = await request(http).get('/rate-limited');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('37');
    expect(limited.body).toMatchObject({ code: 'RATE_LIMITED', retryAfter: 37 });
    const throttled = await request(http).get('/throttled');
    expect(throttled.status).toBe(429);
    expect(throttled.headers['retry-after']).toBeUndefined();
  });

  it('answers the integration API’s errors as problem details (RFC 9457), keeping their members', async () => {
    const http = app.getHttpServer();
    const problem = 'application/problem+json; charset=utf-8';
    const missing = await request(http).get('/api/v1/ext/v1/missing');
    expect(missing.status).toBe(404);
    expect(missing.headers['content-type']).toBe(problem);
    expect(missing.body).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      detail: 'Project not found',
      code: 'NOT_FOUND',
      message: 'Project not found',
    });
    const limited = await request(http).get('/api/v1/ext/v1/rate-limited');
    expect(limited.headers['content-type']).toBe(problem);
    expect(limited.headers['retry-after']).toBe('37');
    expect(limited.body).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfter: 37 });
    const busyRes = await request(http).get('/api/v1/ext/v1/lock-busy');
    expect(busyRes.status).toBe(503);
    expect(busyRes.headers['retry-after']).toBe('2');
    expect(busyRes.body).toMatchObject({ status: 503, code: 'BUSY' });
    const boom = await request(http).get('/api/v1/ext/v1/boom');
    expect(boom.status).toBe(500);
    expect(boom.headers['content-type']).toBe(problem);
    expect(boom.body).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'Internal server error',
      statusCode: 500,
      message: 'Internal server error',
    });
    // Elsewhere, Nest's answer as before.
    const other = await request(http).get('/missing');
    expect(other.headers['content-type']).toMatch(/^application\/json/);
    expect(other.body.type).toBeUndefined();
  });
});
