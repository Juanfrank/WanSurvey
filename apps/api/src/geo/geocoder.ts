import { Logger } from '@nestjs/common';
import { external } from '../common/log.js';
/** A point found for an address, with how precise the match is. */
export interface GeoPoint {
  lat: number;
  lng: number;
  /** e.g. `house`, `street`, `city` (Nominatim's address type), or `not_found`. */
  quality: string;
}

/**
 * Turns addresses into coordinates. A port: Nominatim (OpenStreetMap) is the first adapter;
 * a commercial service or a self-hosted Nominatim plugs in the same way.
 */
export interface Geocoder {
  readonly name: string;
  /** null when nothing matches. Throws on service errors. */
  geocode(address: string): Promise<GeoPoint | null>;
}

export const GEOCODER = Symbol('GEOCODER');

/** Collapses case, spacing and punctuation, so the same address is looked up once. */
export function normaliseAddress(address: string): string {
  return address
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[.,;#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One request to the service, answer included; a hung service would hold the queue for 300 s. */
export const GEOCODER_TIMEOUT_MS = 10_000;
/** Addresses remembered (least recently used dropped first): a few MB at most. */
export const GEOCODER_CACHE_MAX = 10_000;
/**
 * Lookups waiting their turn. At one per second this is ~17 minutes of work already queued;
 * beyond it a lookup is refused at once (GeocoderBusyError) instead of growing the queue, and
 * the geocoding job waits and asks again.
 */
export const GEOCODER_QUEUE_MAX = 1000;

/** Thrown when the queue is full: try again later. */
export class GeocoderBusyError extends Error {
  constructor() {
    super('The geocoder is busy: too many addresses waiting, try again later');
  }
}

/**
 * Nominatim, following its usage policy: an identifying User-Agent with a contact e-mail, at
 * most one request per second, and results cached so an address is never asked twice.
 */
export class NominatimGeocoder implements Geocoder {
  readonly name = 'nominatim';
  private readonly logger = new Logger('Geocoder');
  /** In insertion order; a hit is moved to the end, so the first key is the least recently used. */
  private readonly cache = new Map<string, GeoPoint | null>();
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private warnedAt = 0;
  private last = 0;

  constructor(
    private readonly baseUrl: string,
    /** The contact Nominatim asks for, or how to read it at each request (changed in the app). */
    private readonly contact: string | (() => string),
    private readonly minIntervalMs = 1000,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly limits: { cacheMax?: number; queueMax?: number; timeoutMs?: number } = {},
  ) {}

  /** How many addresses are cached (tests). */
  get cached() {
    return this.cache.size;
  }

  private hit(key: string): { point: GeoPoint | null } | undefined {
    const point = this.cache.get(key);
    if (point === undefined) return undefined;
    this.cache.delete(key);
    this.cache.set(key, point);
    return { point };
  }

  private remember(key: string, point: GeoPoint | null) {
    this.cache.delete(key);
    this.cache.set(key, point);
    const max = this.limits.cacheMax ?? GEOCODER_CACHE_MAX;
    // The oldest first (a Map keeps its keys in the order they were set).
    for (const k of this.cache.keys()) {
      if (this.cache.size <= max) break;
      this.cache.delete(k);
    }
  }

  geocode(address: string): Promise<GeoPoint | null> {
    const key = normaliseAddress(address);
    if (!key) return Promise.resolve(null);
    const cached = this.hit(key);
    if (cached) return Promise.resolve(cached.point);
    if (this.waiting >= (this.limits.queueMax ?? GEOCODER_QUEUE_MAX)) {
      // Once a minute at most: the callers try again.
      if (Date.now() - this.warnedAt > 60_000) {
        this.warnedAt = Date.now();
        this.logger.warn(`Geocoder queue full (${this.waiting} waiting): lookups refused`);
      }
      return Promise.reject(new GeocoderBusyError());
    }
    this.waiting++;
    // Requests run one after another, spaced by the minimum interval.
    const run = this.queue.then(async () => {
      this.waiting--;
      const again = this.hit(key);
      if (again) return again.point;
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      const url = new URL('/search', this.baseUrl);
      url.searchParams.set('q', address);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('limit', '1');
      url.searchParams.set('addressdetails', '0');
      const email = typeof this.contact === 'function' ? this.contact() : this.contact;
      url.searchParams.set('email', email);
      const done = external('geocoder', 'search');
      const res = await this.fetchImpl(url, {
        headers: { 'User-Agent': `WanSurvey/0.1 (${email})`, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.limits.timeoutMs ?? GEOCODER_TIMEOUT_MS),
      }).catch((e: unknown) => {
        done('error', e);
        throw e;
      });
      done(res.status);
      if (!res.ok) throw new Error(`Geocoder answered ${res.status}`);
      const body = (await res.json()) as {
        lat: string;
        lon: string;
        addresstype?: string;
        type?: string;
      }[];
      const hit = body[0];
      const point = hit
        ? {
            lat: Number(hit.lat),
            lng: Number(hit.lon),
            quality: hit.addresstype ?? hit.type ?? 'unknown',
          }
        : null;
      this.remember(key, point);
      return point;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
