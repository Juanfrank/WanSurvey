import { scrub } from '../common/scrub.js';
import { currentTrace, newSpanId, type TraceContext } from '../common/trace.js';
import { isUuid } from '../common/uuid.js';

/**
 * Telemetry to Azure Application Insights, without its SDK, as small JSON envelopes to the
 * ingestion API:
 *
 * - every failure that matters: an exception no handler caught, a request that ended in 5xx, a job
 *   that failed for good;
 * - a sample of the other API requests (`samplePercent`, decided once per request at its start:
 *   method, route pattern, status and duration), each marked with its sampling rate so that
 *   Application Insights counts the whole from it;
 * - for those sampled requests, their SQL statements as dependencies (the statement's kind and
 *   text, which holds placeholders and never values, and its duration).
 *
 * Each item carries its request's trace id as the operation id (common/trace.ts), the same as the
 * log lines' `traceId`. What is sent is cleaned first: e-mail addresses, long numbers, passwords and
 * tokens, query strings and quoted values are removed, and neither request bodies, headers,
 * cookies, user names nor the client's address are ever included.
 *
 * Off unless `APPLICATIONINSIGHTS_CONNECTION_STRING` is set (App Service's own name for it).
 * Not the OpenTelemetry distro: that would add a large dependency tree and patch every module
 * the app loads, for these few items.
 */

/** The ingestion address and key of a connection string, or null if it is not one. */
export function parseConnectionString(text: string): { key: string; endpoint: string } | null {
  const parts = Object.fromEntries(
    text
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf('=');
        return [p.slice(0, i).toLowerCase(), p.slice(i + 1)] as const;
      }),
  );
  const key = parts.instrumentationkey ?? '';
  if (!isUuid(key)) return null;
  let endpoint = parts.ingestionendpoint ?? 'https://dc.services.visualstudio.com/';
  if (!/^https?:\/\//i.test(endpoint)) return null;
  if (!endpoint.endsWith('/')) endpoint += '/';
  return { key, endpoint };
}

// The same cleaning as the log stream's (common/log.ts): one function for both.
export { scrub };

export interface TelemetryOptions {
  connectionString: string;
  /** `wansurvey-api` or `wansurvey-worker`: the cloud role name that Application Insights groups by. */
  role: string;
  version: string;
  /** For tests. */
  fetcher?: typeof fetch;
  /** Milliseconds between the sends of what has gathered; 0: only when asked. */
  intervalMs?: number;
  /** Share of the successful requests reported, in percent (0: failures only, the default). */
  samplePercent?: number;
}

interface Envelope {
  name: string;
  time: string;
  iKey: string;
  /** Percent of such items sent (Application Insights counts each as 100 / sampleRate). */
  sampleRate?: number;
  tags: Record<string, string>;
  data: { baseType: string; baseData: Record<string, unknown> };
}

const SEND_TIMEOUT_MS = 5_000;
/** Items kept between two sends at most (the oldest go first): about 1 MB. */
const MAX_QUEUE = 2_000;
/** Exceptions per minute: a failure that repeats must not become a flood. */
const MAX_PER_MINUTE = 30;

export class Telemetry {
  private target: { key: string; endpoint: string } | null = null;
  private options: TelemetryOptions | null = null;
  private queue: Envelope[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private window = { start: 0, count: 0 };
  private flushing: Promise<void> | null = null;

  get enabled(): boolean {
    return this.target !== null;
  }

  /** Share of the successful requests to report, in percent (0 when off). */
  get samplePercent(): number {
    return this.target ? Math.min(100, Math.max(0, this.options?.samplePercent ?? 0)) : 0;
  }

  /** Starts (or restarts) reporting; false if the connection string is not valid. */
  init(options: TelemetryOptions): boolean {
    this.stop();
    const target = parseConnectionString(options.connectionString);
    if (!target) return false;
    this.target = target;
    this.options = options;
    const every = options.intervalMs ?? 5_000;
    if (every > 0) {
      this.timer = setInterval(() => void this.flush(), every);
      this.timer.unref();
    }
    return true;
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.target = null;
    this.queue = [];
  }

  private envelope(
    kind: 'Exception' | 'Request' | 'RemoteDependency',
    baseType: string,
    baseData: Record<string, unknown>,
    /** The operation (request) the item belongs to: its trace, and the span of its parent. */
    operation?: { traceId: string; parentId?: string; name?: string },
    sampleRate?: number,
  ): void {
    if (!this.target || !this.options) return;
    const compact = this.target.key.replace(/-/g, '');
    this.queue.push({
      name: `Microsoft.ApplicationInsights.${compact}.${kind}`,
      time: new Date().toISOString(),
      iKey: this.target.key,
      ...(sampleRate !== undefined && sampleRate < 100 ? { sampleRate } : {}),
      tags: {
        'ai.cloud.role': this.options.role,
        'ai.application.ver': this.options.version,
        // The client's address is not collected.
        'ai.location.ip': '0.0.0.0',
        'ai.internal.sdkVersion': 'wansurvey:2',
        ...(operation
          ? {
              'ai.operation.id': operation.traceId,
              ...(operation.parentId ? { 'ai.operation.parentId': operation.parentId } : {}),
              ...(operation.name ? { 'ai.operation.name': operation.name } : {}),
            }
          : {}),
      },
      data: { baseType, baseData },
    });
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
  }

  /** An exception, cleaned. `severity` 3 is an error, 4 is critical. */
  trackException(
    error: unknown,
    properties: Record<string, string> = {},
    severity: 3 | 4 = 3,
  ): void {
    if (!this.target) return;
    const now = Date.now();
    if (now - this.window.start > 60_000) this.window = { start: now, count: 0 };
    if (++this.window.count > MAX_PER_MINUTE) return;
    const e = error instanceof Error ? error : new Error(String(error));
    const trace = currentTrace();
    this.envelope(
      'Exception',
      'ExceptionData',
      {
        ver: 2,
        exceptions: [
          {
            typeName: e.name || 'Error',
            message: scrub(e.message || e.name || 'Error'),
            hasFullStack: !!e.stack,
            ...(e.stack ? { stack: scrub(e.stack.split('\n').slice(1, 40).join('\n'), 8000) } : {}),
          },
        ],
        severityLevel: severity,
        properties: Object.fromEntries(
          Object.entries(properties).map(([k, v]) => [k, scrub(v, 300)]),
        ),
      },
      trace && { traceId: trace.traceId, parentId: trace.spanId },
    );
  }

  /**
   * A request: its method, the route pattern (not the address), status and duration. One that
   * failed (5xx) is always sent; another only when its trace was sampled, marked with the rate.
   */
  trackRequest(r: {
    method: string;
    route: string;
    status: number;
    durationMs: number;
    trace?: TraceContext;
  }): void {
    if (!this.target) return;
    const failed = r.status >= 500;
    if (!failed && !r.trace?.sampled) return;
    const name = `${r.method} ${scrub(r.route, 200)}`;
    this.envelope(
      'Request',
      'RequestData',
      {
        ver: 2,
        id: r.trace?.spanId ?? newSpanId(),
        name,
        duration: timeSpan(r.durationMs),
        responseCode: String(r.status),
        success: !failed,
        ...(r.trace ? { properties: { requestId: r.trace.requestId } } : {}),
      },
      r.trace && { traceId: r.trace.traceId, parentId: r.trace.parentId, name },
      failed ? 100 : this.samplePercent,
    );
  }

  /**
   * A call the request under way made (a SQL statement), when that request is sampled: what kind
   * of call, to what, its text without values, how long and whether it succeeded.
   */
  trackDependency(d: {
    type: 'SQL';
    target: string;
    name: string;
    data: string;
    durationMs: number;
    success: boolean;
  }): void {
    if (!this.target) return;
    const trace = currentTrace();
    if (!trace?.sampled) return;
    this.envelope(
      'RemoteDependency',
      'RemoteDependencyData',
      {
        ver: 2,
        id: newSpanId(),
        type: d.type,
        target: scrub(d.target, 200),
        name: scrub(d.name, 200),
        data: scrub(d.data, 1000),
        duration: timeSpan(d.durationMs),
        success: d.success,
      },
      { traceId: trace.traceId, parentId: trace.spanId },
      this.samplePercent,
    );
  }

  /** Sends what has gathered; a failure drops it (reporting never holds up the application). */
  flush(timeoutMs = SEND_TIMEOUT_MS): Promise<void> {
    if (!this.target || !this.queue.length) return this.flushing ?? Promise.resolve();
    if (this.flushing) return this.flushing;
    const batch = this.queue.splice(0, this.queue.length);
    const url = `${this.target.endpoint}v2/track`;
    const send = this.options?.fetcher ?? fetch;
    this.flushing = send(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }
}

/** A duration as Application Insights writes it: `hh:mm:ss.fff` (days are not needed here). */
function timeSpan(durationMs: number): string {
  const ms = Math.max(0, Math.round(durationMs));
  const pad = (n: number, w: number) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3_600_000), 2)}:${pad(Math.floor(ms / 60_000) % 60, 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
}

/** The one reporter of the process. */
export const telemetry = new Telemetry();
