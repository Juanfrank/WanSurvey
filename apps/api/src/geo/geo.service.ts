import { Inject, Injectable, Logger } from '@nestjs/common';
import { must } from '@wansurvey/schema';
import { randomUUID } from 'node:crypto';
import {
  CASES_REPO,
  type CasesRepo,
  type CasesTx,
  type GeocodeJobRow,
} from '../cases/cases-repo.js';
import { GEOCODER, GeocoderBusyError, type Geocoder } from './geocoder.js';

/** How long a job waits before asking again when the geocoder's queue is full. */
const BUSY_WAIT_MS = 5_000;
/**
 * A run not heard from for this long has stopped (its process ended): it no longer counts as
 * running, and a new one may start. A run is heard from at each address and each busy wait.
 */
export const GEOCODE_STALE_MS = 5 * 60_000;

export interface GeocodeJob {
  running: boolean;
  total: number;
  done: number;
  found: number;
  notFound: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

/**
 * Geocodes a project's address contacts in the background, one run per project at a time.
 * The run is kept in the database (`geocode_jobs`), not in the memory of the process that runs
 * it, so any API process (WEB_CONCURRENCY, several instances) answers its status and refuses a
 * second start while it goes on.
 */
@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);

  constructor(
    @Inject(CASES_REPO) private readonly repo: CasesRepo,
    @Inject(GEOCODER) readonly geocoder: Geocoder | null,
  ) {}

  /** The project's run as people see it: the one under way, or the last one. */
  async status(tenantId: string, projectId: string): Promise<GeocodeJob | null> {
    const row = await this.repo.inTenant(tenantId, (t) => t.geocodeJob(projectId));
    return row ? view(row) : null;
  }

  /** Address contacts of the project not geocoded yet (or all, when `again`). */
  pending(tenantId: string, projectId: string, limit: number, again = false) {
    return this.repo.inTenant(tenantId, (t) => t.pendingAddresses(projectId, limit, again));
  }

  /**
   * Starts a run over the given contacts and returns at once, or null when one is under way
   * (in this process or another). `claimed` runs in the transaction that takes the run, so what
   * it writes (the audit entry) is kept only by the start that wins.
   */
  async start(
    tenantId: string,
    projectId: string,
    todo: { id: string; value: string }[],
    claimed?: (t: CasesTx) => Promise<unknown>,
  ): Promise<GeocodeJob | null> {
    // The caller answers GEOCODER_OFF first.
    const geocoder = must(this.geocoder, 'a geocoder set up');
    const runId = randomUUID();
    const won = await this.repo.inTenant(tenantId, async (t) => {
      const staleBefore = new Date(Date.now() - GEOCODE_STALE_MS);
      if (!(await t.claimGeocodeJob(projectId, runId, todo.length, staleBefore))) return false;
      await claimed?.(t);
      return true;
    });
    if (!won) return null;
    void this.run(tenantId, projectId, runId, todo, geocoder);
    const now = new Date().toISOString();
    return {
      running: true,
      total: todo.length,
      done: 0,
      found: 0,
      notFound: 0,
      failed: 0,
      startedAt: now,
      finishedAt: null,
      error: null,
    };
  }

  private async run(
    tenantId: string,
    projectId: string,
    runId: string,
    todo: { id: string; value: string }[],
    geocoder: Geocoder,
  ) {
    /** Counts a step of this run; false once another run holds the project (this one stops). */
    const record = (
      step: Parameters<CasesTx['recordGeocode']>[2],
      also?: (t: CasesTx) => Promise<void>,
      finished = false,
    ) =>
      this.repo.inTenant(tenantId, async (t) => {
        if (!(await t.recordGeocode(projectId, runId, step, finished))) return false;
        await also?.(t);
        return true;
      });
    try {
      for (const c of todo) {
        let held: boolean;
        try {
          let point;
          // A full queue is a reason to wait, not a failure of this address.
          for (;;) {
            try {
              point = await geocoder.geocode(c.value);
              break;
            } catch (e) {
              if (!(e instanceof GeocoderBusyError)) throw e;
              await new Promise((r) => setTimeout(r, BUSY_WAIT_MS));
              // Still alive: the wait does not make the run look stopped.
              if (!(await record({}))) return;
            }
          }
          const found = point ?? null;
          // The point is written with its count, and only while this run holds the project.
          held = await record(found ? { found: 1 } : { notFound: 1 }, (t) =>
            t.setGeocode(c.id, found),
          );
        } catch (e) {
          const error = (e as Error).message;
          this.logger.warn(`Geocoding failed: ${error}`);
          held = await record({ failed: 1, error });
        }
        if (!held) {
          this.logger.warn(`Geocoding of project ${projectId} was taken over; this run stops`);
          return;
        }
      }
      await record({}, undefined, true);
    } catch (e) {
      // The database is out of reach: the run stops, and shows as stopped once it goes stale.
      this.logger.error(`Geocoding of project ${projectId} stopped: ${(e as Error).message}`);
    }
  }
}

function view(r: GeocodeJobRow): GeocodeJob {
  const running = !r.finishedAt && r.heartbeatAt.getTime() > Date.now() - GEOCODE_STALE_MS;
  return {
    running,
    total: r.total,
    done: r.done,
    found: r.found,
    notFound: r.notFound,
    failed: r.failed,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    error: r.error ?? (!r.finishedAt && !running ? 'The run stopped before it finished' : null),
  };
}
