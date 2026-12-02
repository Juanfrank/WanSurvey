import { randomUUID } from 'node:crypto';
import { scrub } from '../common/scrub.js';

/**
 * Error reporting to Azure Application Insights, without its SDK: the failures that matter (an
 * exception no handler caught, a request that ended in 5xx, a job that failed for good) are sent to
 * the ingestion API as small JSON envelopes. What is sent is cleaned first: e-mail addresses, long
 * numbers, passwords and tokens, query strings and quoted values are removed, and neither request
 * bodies, headers, cookies, user names nor the client's address are ever included.
 *
 * Off unless `APPLICATIONINSIGHTS_CONNECTION_STRING` is set (App Service's own name for it).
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
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return null;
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
}

interface Envelope {
  name: string;
  time: string;
  iKey: string;
  tags: Record<string, string>;
  data: { baseType: string; baseData: Record<string, unknown> };
}

const SEND_TIMEOUT_MS = 5_000;
const MAX_QUEUE = 100;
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
    kind: 'Exception' | 'Request',
    baseType: string,
    baseData: Record<string, unknown>,
  ): void {
    if (!this.target || !this.options) return;
    const compact = this.target.key.replace(/-/g, '');
    this.queue.push({
      name: `Microsoft.ApplicationInsights.${compact}.${kind}`,
      time: new Date().toISOString(),
      iKey: this.target.key,
      tags: {
        'ai.cloud.role': this.options.role,
        'ai.application.ver': this.options.version,
        // The client's address is not collected.
        'ai.location.ip': '0.0.0.0',
        'ai.internal.sdkVersion': 'wansurvey:1',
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
    this.envelope('Exception', 'ExceptionData', {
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
    });
  }

  /** A request that failed: its method, the route pattern (not the address), status and duration. */
  trackRequest(r: { method: string; route: string; status: number; durationMs: number }): void {
    if (!this.target) return;
    const ms = Math.max(0, Math.round(r.durationMs));
    const pad = (n: number, w: number) => String(n).padStart(w, '0');
    this.envelope('Request', 'RequestData', {
      ver: 2,
      id: randomUUID(),
      name: `${r.method} ${scrub(r.route, 200)}`,
      duration: `00:${pad(Math.floor(ms / 60_000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`,
      responseCode: String(r.status),
      success: r.status < 500,
    });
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

/** The one reporter of the process. */
export const telemetry = new Telemetry();
