/** Tries of a background job (export, scanned batch) before it is marked failed. */
export const MAX_JOB_ATTEMPTS = 3;
/**
 * A running job whose worker has not renewed its claim for this long lost its worker, and is
 * taken again. A live worker renews it every `HEARTBEAT_MS`, however long the job takes.
 */
export const STUCK_AFTER_MS = 30 * 60_000;
/** How often a worker renews the claim of the job it is running (`heartbeat_at`). */
export const HEARTBEAT_MS = 60_000;

/**
 * The job is no longer this worker's: taken by another (its claim went stale) or ended meanwhile
 * (deleted, expired). This worker stops writing.
 */
export class LostClaim extends Error {
  constructor(what: string) {
    super(`${what} is no longer held by this worker (taken by another, or ended)`);
    this.name = 'LostClaim';
  }
}

/** A running job's heartbeat: see `heartbeat`. */
export interface Heartbeat {
  /** Whether a renewal found the claim gone (the job was taken by another worker). */
  readonly lost: boolean;
  /** Throws `LostClaim` once the claim is known to be gone. */
  check(): void;
  stop(): void;
}

/**
 * Renews a job's claim every `everyMs` while it runs, so a long job whose worker is alive is
 * never taken by another. `beat` renews it and says whether this worker still holds it; a renewal
 * that fails (the database busy) is tried again at the next beat, as the job is only taken once
 * its heartbeat is `STUCK_AFTER_MS` old. Beats never overlap.
 */
export function heartbeat(
  what: string,
  beat: () => Promise<boolean>,
  everyMs = HEARTBEAT_MS,
): Heartbeat {
  let lost = false;
  let busy = false;
  const timer = setInterval(() => {
    if (busy || lost) return;
    busy = true;
    beat()
      .then(
        (held) => {
          if (!held) lost = true;
        },
        () => undefined,
      )
      .finally(() => (busy = false));
  }, everyMs);
  timer.unref?.();
  return {
    get lost() {
      return lost;
    },
    check() {
      if (lost) throw new LostClaim(what);
    },
    stop() {
      clearInterval(timer);
    },
  };
}
