import { AnswerValueSchema, MAX_TEXT_ANSWER, MODES, PARADATA_TYPES } from '@wansurvey/schema';
import { z } from 'zod';

export const MAX_OPS = 2000;

/**
 * What one sync of a respondent (the public survey routes, where the link is the only
 * credential and an open link makes anyone one) may carry: bounds on each part, so a script
 * cannot fill the database through them (L3). The interviewers' devices keep `MAX_OPS` and the
 * looser bounds below.
 */
export const RESPONDENT_MAX_OPS = 200;
/** The engine's snapshot, as JSON (UTF-8 bytes). */
export const RESPONDENT_MAX_STATE_BYTES = 256 * 1024;
/** One paradata event's details, as JSON (UTF-8 bytes): a few keys and short values. */
export const RESPONDENT_MAX_PAYLOAD_BYTES = 4 * 1024;
/** A question key in a path, as in an answer's `variable`. */
export const MAX_KEY_LENGTH = 200;

/** The size of a value as JSON, in UTF-8 bytes. */
export const jsonBytes = (v: unknown) => {
  // JSON.stringify gives undefined, not text, for a function or a symbol.
  const text: string | undefined = v === undefined ? undefined : JSON.stringify(v);
  return text === undefined ? 0 : Buffer.byteLength(text, 'utf8');
};

/** The longest text anywhere in an answer (a roster's rows, a grid's row names included). */
export function longestText(v: unknown): number {
  if (typeof v === 'string') return v.length;
  let max = 0;
  if (Array.isArray(v)) for (const x of v) max = Math.max(max, longestText(x));
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) max = Math.max(max, k.length, longestText(x));
  return max;
}

export const DeviceId = z.string().min(8).max(100);

export const StartBody = z.object({
  id: z.uuid(),
  caseId: z.uuid(),
  questionnaireId: z.uuid(),
  mode: z.enum(MODES),
  language: z.string().min(2).max(16).optional(),
  deviceId: DeviceId,
});
export type StartBody = z.infer<typeof StartBody>;

const AnswerOp = z.object({
  seq: z.number().int().positive(),
  kind: z.literal('answer'),
  variable: z.string().min(1).max(MAX_KEY_LENGTH),
  oldValue: AnswerValueSchema.nullable().optional(),
  newValue: AnswerValueSchema.nullable().optional(),
  at: z.iso.datetime(),
  source: z.enum(['interviewer', 'respondent', 'reviewer', 'system']),
  reason: z.string().max(40).nullable().optional(),
});
const ParadataOp = z.object({
  seq: z.number().int().positive(),
  kind: z.literal('paradata'),
  type: z.enum(PARADATA_TYPES),
  at: z.iso.datetime(),
  monotonicMs: z.number().nonnegative().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export const Op = z.discriminatedUnion('kind', [AnswerOp, ParadataOp]);

/**
 * A respondent's answer: no text longer than the engine lets anyone give (`MAX_TEXT_ANSWER`),
 * and no value larger than a whole snapshot.
 */
const RespondentValue = AnswerValueSchema.nullable()
  .optional()
  .refine((v) => longestText(v) <= MAX_TEXT_ANSWER, {
    message: `Text answers are at most ${MAX_TEXT_ANSWER} characters`,
  })
  .refine((v) => jsonBytes(v) <= RESPONDENT_MAX_STATE_BYTES, {
    message: `An answer is at most ${RESPONDENT_MAX_STATE_BYTES} bytes`,
  });
const RespondentOp = z.discriminatedUnion('kind', [
  AnswerOp.extend({ oldValue: RespondentValue, newValue: RespondentValue }),
  ParadataOp.extend({
    payload: z
      .record(z.string(), z.unknown())
      .refine((p) => jsonBytes(p) <= RESPONDENT_MAX_PAYLOAD_BYTES, {
        message: `Paradata details are at most ${RESPONDENT_MAX_PAYLOAD_BYTES} bytes`,
      })
      .default({}),
  }),
]);
/** A respondent's snapshot: the engine's state, up to `RESPONDENT_MAX_STATE_BYTES` as JSON. */
const RespondentState = z
  .record(z.string(), z.unknown())
  .refine((s) => jsonBytes(s) <= RESPONDENT_MAX_STATE_BYTES, {
    message: `The snapshot is at most ${RESPONDENT_MAX_STATE_BYTES} bytes`,
  });

/** Starts an interview the server has not seen (an offline device, slice 8). */
export const OfflineStart = z.object({
  caseId: z.uuid(),
  questionnaireVersionId: z.uuid(),
  mode: z.enum(MODES),
  language: z.string().min(2).max(16),
  startedAt: z.iso.datetime(),
});

export const SyncItem = z.object({
  id: z.uuid(),
  start: OfflineStart.optional(),
  ops: z.array(Op).max(MAX_OPS),
  /** The engine snapshot after the last op in `ops`. */
  state: z.record(z.string(), z.unknown()).optional(),
  /**
   * The server's `stateVersion` the snapshot builds on (devices that predate it leave it out).
   * A snapshot on an older version than the server's, written meanwhile by another device or a
   * reviewer, is refused (`STALE_STATE`); its changes are still recorded.
   */
  baseVersion: z.number().int().nonnegative().optional(),
  position: z.string().max(200).nullable().optional(),
  activeMs: z.number().int().nonnegative().optional(),
  totalMs: z.number().int().nonnegative().optional(),
});
export type SyncItem = z.infer<typeof SyncItem>;

/**
 * One sync of a respondent's survey (`public/s/:token/sync`): the interview is the link's, so no
 * id or start; at most `RESPONDENT_MAX_OPS` changes, each bounded, and a bounded snapshot.
 */
export const RespondentSyncItem = SyncItem.omit({ id: true, start: true }).extend({
  ops: z.array(RespondentOp).max(RESPONDENT_MAX_OPS),
  state: RespondentState.optional(),
});

export const SyncBody = z.object({
  deviceId: DeviceId,
  interviews: z.array(SyncItem).max(50),
  /**
   * The project a device's "Sync now" is for: the server notes when that device last
   * synchronised with it (169). Left out by the background sends of an open interview.
   */
  projectId: z.uuid().optional(),
  /**
   * Other projects this device holds data of: the answer says which of them (and of
   * `projectId`) are closed, so the device removes what it keeps of them once all is sent.
   */
  projectIds: z.array(z.uuid()).max(100).optional(),
});

export const SubmitBody = z.object({
  deviceId: DeviceId,
  /** The client's last change number: everything up to it must be synced. */
  seq: z.number().int().nonnegative(),
  /** The path the client walked, checked against the server's own run. */
  path: z.array(z.string().max(MAX_KEY_LENGTH)).max(20_000),
});
export type SubmitBody = z.infer<typeof SubmitBody>;
