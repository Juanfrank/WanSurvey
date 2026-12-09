import { AsyncResource } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';

/**
 * Notifications between processes (M2): the worker (or the API itself) announces that a
 * project's figures changed, and every API process with a live dashboard open reacts. Through
 * Redis when it is configured (every instance and every process); without it, in this process
 * only (`LocalBus`), or among the HTTP workers of one instance (`ClusterBus`).
 */
export interface Bus {
  publish(channel: string, message: Record<string, unknown>): Promise<void>;
  /** Returns the function that stops listening. */
  subscribe(channel: string, fn: (message: Record<string, unknown>) => void): () => void;
  close(): Promise<void>;
}

export const BUS = Symbol('BUS');

/** How long the first publish waits for Redis to connect (ioredis's default is 10 s). */
const REDIS_CONNECT_TIMEOUT_MS = 3_000;

/** One process (development and tests). */
export class LocalBus implements Bus {
  private readonly emitter = new EventEmitter().setMaxListeners(0);

  async publish(channel: string, message: Record<string, unknown>) {
    this.emitter.emit(channel, message);
  }

  subscribe(channel: string, fn: (message: Record<string, unknown>) => void) {
    // A listener runs in its subscriber's context, not the publisher's: what a live dashboard
    // reads after a job announced a change is the request's work, on the API's pool, not the
    // job's (`db/job-context.ts`).
    const listener = AsyncResource.bind(fn);
    this.emitter.on(channel, listener);
    return () => void this.emitter.off(channel, listener);
  }

  async close() {
    this.emitter.removeAllListeners();
  }
}

/** A notice between the HTTP workers of one instance, through their primary (`ClusterBus`). */
export interface ClusterBusMessage {
  type: 'wansurvey:bus';
  channel: string;
  message: Record<string, unknown>;
}

export const isClusterBusMessage = (m: unknown): m is ClusterBusMessage =>
  !!m &&
  typeof m === 'object' &&
  (m as { type?: unknown }).type === 'wansurvey:bus' &&
  typeof (m as { channel?: unknown }).channel === 'string' &&
  !!(m as { message?: unknown }).message &&
  typeof (m as { message?: unknown }).message === 'object';

/** The IPC channel to the primary, as a worker of `node:cluster` has it (`process`). */
export interface ClusterPort {
  send?: (
    message: unknown,
    sendHandle?: undefined,
    options?: object,
    cb?: (e: Error | null) => void,
  ) => boolean;
  readonly connected?: boolean;
  on(event: 'message', fn: (message: unknown) => void): unknown;
  off(event: 'message', fn: (message: unknown) => void): unknown;
}

/**
 * The HTTP workers of one instance without Redis (WEB_CONCURRENCY > 1): what one worker publishes
 * reaches its own subscribers at once, and the other workers' through the primary, which passes
 * it on (`cluster/primary.ts`). Best effort, as with Redis: a notice lost while a worker restarts
 * is made up by the dashboards' own refresh and the configuration caches' minute.
 */
export class ClusterBus implements Bus {
  private readonly local = new LocalBus();
  private readonly logger = new Logger('Bus');
  private readonly onMessage = (m: unknown) => {
    if (isClusterBusMessage(m)) void this.local.publish(m.channel, m.message);
  };

  constructor(private readonly port: ClusterPort = process) {
    port.on('message', this.onMessage);
  }

  async publish(channel: string, message: Record<string, unknown>) {
    await this.local.publish(channel, message);
    if (!this.port.send || this.port.connected === false) return;
    const out: ClusterBusMessage = { type: 'wansurvey:bus', channel, message };
    try {
      this.port.send(out, undefined, {}, (e) => {
        if (e) this.logger.warn(`Not passed to the other workers on ${channel}: ${e.message}`);
      });
    } catch (e) {
      this.logger.warn(`Not passed to the other workers on ${channel}: ${(e as Error).message}`);
    }
  }

  subscribe(channel: string, fn: (message: Record<string, unknown>) => void) {
    return this.local.subscribe(channel, fn);
  }

  async close() {
    this.port.off('message', this.onMessage);
    await this.local.close();
  }
}

/** Redis pub/sub: one connection publishes, one listens to the channels anyone here wants. */
export class RedisBus implements Bus {
  private readonly pub: Redis;
  private sub: Redis | null = null;
  private readonly local = new LocalBus();
  private readonly counts = new Map<string, number>();

  private readonly logger = new Logger('Bus');

  constructor(private readonly url: string) {
    // Notifications are best effort (dashboards also refresh on their own): publishing never
    // waits for an unreachable Redis, and its errors are logged, never thrown. The first publish
    // connects, and waits at most 3 s for a Redis that does not answer.
    this.pub = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
    });
    this.pub.on('error', (e: Error) => this.logger.warn(`Redis (publish): ${e.message}`));
  }

  async publish(channel: string, message: Record<string, unknown>) {
    try {
      if (this.pub.status === 'wait') await this.pub.connect();
      await this.pub.publish(channel, JSON.stringify(message));
    } catch (e) {
      this.logger.warn(`Not published on ${channel}: ${(e as Error).message}`);
    }
  }

  subscribe(channel: string, fn: (message: Record<string, unknown>) => void) {
    if (!this.sub) {
      this.sub = new Redis(this.url);
      this.sub.on('error', (e: Error) => this.logger.warn(`Redis (subscribe): ${e.message}`));
      this.sub.on('message', (ch: string, raw: string) => {
        try {
          void this.local.publish(ch, JSON.parse(raw) as Record<string, unknown>);
        } catch {
          // Not ours.
        }
      });
    }
    const n = this.counts.get(channel) ?? 0;
    if (n === 0) this.sub.subscribe(channel).catch((e: Error) => this.fail('subscribe', e));
    this.counts.set(channel, n + 1);
    const off = this.local.subscribe(channel, fn);
    return () => {
      off();
      const left = (this.counts.get(channel) ?? 1) - 1;
      this.counts.set(channel, left);
      if (left === 0) {
        this.counts.delete(channel);
        this.sub?.unsubscribe(channel).catch((e: Error) => this.fail('unsubscribe', e));
      }
    };
  }

  private fail(what: string, e: Error) {
    this.logger.warn(`Redis ${what} failed: ${e.message}`);
  }

  async close() {
    this.pub.disconnect();
    this.sub?.disconnect();
    await this.local.close();
  }
}

export const projectChannel = (projectId: string) => `project:${projectId}`;
