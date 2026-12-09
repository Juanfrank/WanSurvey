import { MAX_TEXT_ANSWER } from '@wansurvey/schema';
import { describe, expect, it } from 'vitest';
import { RespondentSync } from '../src/cawi/cawi-respondents.service.js';
import {
  RESPONDENT_MAX_OPS,
  RESPONDENT_MAX_PAYLOAD_BYTES,
  RESPONDENT_MAX_STATE_BYTES,
  SubmitBody,
  SyncBody,
} from '../src/interviews/schemas.js';

const at = '2026-12-01T10:00:00.000Z';
const answer = (seq: number, newValue: unknown) => ({
  seq,
  kind: 'answer',
  variable: 'Q1',
  oldValue: null,
  newValue,
  at,
  source: 'respondent',
});
const paradata = (seq: number, payload: Record<string, unknown>) => ({
  seq,
  kind: 'paradata',
  type: 'enter_question',
  at,
  payload,
});
const sync = (extra: Record<string, unknown>) =>
  RespondentSync.safeParse({ deviceId: 'browser-device-1', ops: [], ...extra });
const issues = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message).join('; ') ?? '';

/** The bounds of what a respondent's sync carries (L3). */
describe('respondent sync limits', () => {
  it('takes a normal sync', () => {
    const r = sync({
      ops: [answer(1, 'Ana'), answer(2, [1, 2]), paradata(3, { key: 'Q1' })],
      state: { answers: { Q1: 'Ana' }, visited: ['Q1'] },
    });
    expect(r.success, issues(r)).toBe(true);
  });

  it('takes at most RESPONDENT_MAX_OPS changes; a device still takes 2000', () => {
    const ops = (n: number) => Array.from({ length: n }, (_, i) => paradata(i + 1, {}));
    expect(sync({ ops: ops(RESPONDENT_MAX_OPS) }).success).toBe(true);
    expect(sync({ ops: ops(RESPONDENT_MAX_OPS + 1) }).success).toBe(false);
    const device = SyncBody.safeParse({
      deviceId: 'tablet-device-1',
      interviews: [{ id: crypto.randomUUID(), ops: ops(2000) }],
    });
    expect(device.success).toBe(true);
  });

  it('refuses a text answer over MAX_TEXT_ANSWER, wherever it is in the value', () => {
    expect(sync({ ops: [answer(1, 'x'.repeat(MAX_TEXT_ANSWER))] }).success).toBe(true);
    const long = 'x'.repeat(MAX_TEXT_ANSWER + 1);
    const r = sync({ ops: [answer(1, long)] });
    expect(r.success).toBe(false);
    expect(issues(r)).toContain(`at most ${MAX_TEXT_ANSWER} characters`);
    expect(sync({ ops: [answer(1, [{ NAME: long }])] }).success).toBe(false);
    expect(sync({ ops: [{ ...answer(1, null), oldValue: long }] }).success).toBe(false);
  });

  it('refuses paradata details over RESPONDENT_MAX_PAYLOAD_BYTES', () => {
    const big = { key: 'x'.repeat(RESPONDENT_MAX_PAYLOAD_BYTES) };
    const r = sync({ ops: [paradata(1, big)] });
    expect(r.success).toBe(false);
    expect(issues(r)).toContain('Paradata details');
  });

  it('refuses a snapshot over RESPONDENT_MAX_STATE_BYTES, counted in UTF-8 bytes', () => {
    const near = RESPONDENT_MAX_STATE_BYTES - 100;
    expect(sync({ state: { answers: { Q1: 'a'.repeat(near) } } }).success).toBe(true);
    // Two bytes per character in UTF-8: half as many characters go over.
    const r = sync({ state: { answers: { Q1: 'ñ'.repeat(near) } } });
    expect(r.success).toBe(false);
    expect(issues(r)).toContain('snapshot');
  });

  it('refuses a submitted path whose keys are longer than an answer key', () => {
    const body = (key: string) =>
      SubmitBody.safeParse({ deviceId: 'browser-device-1', seq: 1, path: ['Q1', key] });
    expect(body('k'.repeat(200)).success).toBe(true);
    expect(body('k'.repeat(201)).success).toBe(false);
  });
});
