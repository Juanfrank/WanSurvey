import { describe, expect, it } from 'vitest';
import {
  DISPOSITIONS,
  dispositionPrecedence,
  finalDisposition,
  interviewOutcome,
  OutcomeSettings,
  projectSettings,
  type Disposition,
} from '../src/index.js';

const ALL = Object.keys(DISPOSITIONS) as Disposition[];
const aapor = (d: Disposition) => DISPOSITIONS[d].aapor;
const group = (d: Disposition) => DISPOSITIONS[d].group;

/** Every history of up to `n` codes, with repeats, in every order. */
function* histories(n: number): Generator<Disposition[]> {
  let level: Disposition[][] = [[]];
  for (let i = 0; i < n; i++) {
    level = level.flatMap((h) => ALL.map((d) => [...h, d]));
    yield* level;
  }
}

/** The rule as AAPOR states it, written independently of the precedence table. */
function expected(h: Disposition[], fallback: Disposition): Disposition {
  const has = (...ds: Disposition[]) => ds.some((d) => h.includes(d));
  const first = (...ds: Disposition[]) => ds.find((d) => h.includes(d));
  if (has('COMPLETE')) return 'COMPLETE';
  if (has('PARTIAL')) return 'PARTIAL';
  // Ineligibility learnt from the person.
  const screened = first('SCREENED_OUT', 'QUOTA_FULL', 'MISIDENTIFIED');
  if (screened) return screened;
  // Eligible, with contact: refusals and break-offs, then other reasons.
  const refused = first('BREAK_OFF', 'REFUSAL');
  if (refused) return refused;
  if (has('LANGUAGE_BARRIER')) return 'LANGUAGE_BARRIER';
  // An address seen not to be a home.
  if (has('NOT_A_DWELLING')) return 'NOT_A_DWELLING';
  // Eligible, never reached in person.
  if (has('NON_CONTACT', 'RESPONDENT_UNAVAILABLE', 'CALLBACK', 'NOBODY_HOME')) return 'NON_CONTACT';
  // A number that reaches nobody.
  const number = first('WRONG_NUMBER', 'DISCONNECTED');
  if (number) return number;
  // Unknown eligibility, the most informative first.
  return (
    first(
      'ADDRESS_NOT_FOUND',
      'ANSWERING_MACHINE',
      'NO_ANSWER',
      'BUSY',
      'EMAIL_BOUNCED',
      'NOT_STARTED',
      'EXPIRED',
      'FIELDWORK_CLOSED',
    ) ?? fallback
  );
}

describe('finalDisposition (AAPOR hierarchy)', () => {
  it('gives the fallback when nothing is known', () => {
    expect(finalDisposition([], 'EXPIRED')).toBe('EXPIRED');
    expect(finalDisposition([null, undefined, 'NOT_A_CODE'], 'FIELDWORK_CLOSED')).toBe(
      'FIELDWORK_CLOSED',
    );
  });

  it('matches the stated hierarchy for every history of up to three codes', () => {
    let n = 0;
    for (const h of histories(3)) {
      expect(finalDisposition(h, 'EXPIRED'), h.join(',')).toBe(expected(h, 'EXPIRED'));
      n++;
    }
    const k = ALL.length;
    expect(n).toBe(k + k ** 2 + k ** 3);
  });

  it('does not depend on the order of the history', () => {
    for (const h of histories(3)) {
      const r = finalDisposition(h);
      expect(finalDisposition([...h].reverse())).toBe(r);
      if (h.length === 3) {
        const [a, b, c] = h as [Disposition, Disposition, Disposition];
        expect(finalDisposition([b, c, a])).toBe(r);
        expect(finalDisposition([c, a, b])).toBe(r);
      }
    }
  });

  it('never lowers the outcome when something is added, and is idempotent', () => {
    for (const h of histories(2)) {
      const r = finalDisposition(h);
      expect(finalDisposition([r])).toBe(r);
      for (const d of ALL)
        expect(dispositionPrecedence(finalDisposition([...h, d]))).toBeGreaterThanOrEqual(
          dispositionPrecedence(r),
        );
    }
  });

  it('keeps the AAPOR order between groups', () => {
    for (const h of histories(3)) {
      const r = finalDisposition(h, 'EXPIRED');
      const codes = h.map(aapor);
      // An interview beats everything.
      if (codes.some((c) => c.startsWith('1.'))) expect(group(r)).toBe('interview');
      // Unknown eligibility only when nothing established it either way.
      if (group(r) === 'unknown_eligibility')
        expect(h.every((d) => group(d) === 'unknown_eligibility')).toBe(true);
      // Contact with an eligible person beats never reaching them.
      if (
        h.some((d) => /^2\.(1|3)/.test(aapor(d))) &&
        !codes.some((c) => /^(1\.|4\.[789])/.test(c))
      )
        expect(aapor(r)).toMatch(/^2\.(1|3)/);
      // The result is always final, and one of the history's own groups.
      expect(r === 'NON_CONTACT' || h.includes(r)).toBe(true);
      expect(DISPOSITIONS[r].final || group(r) === 'unknown_eligibility').toBe(true);
    }
  });

  it('closes the usual telephone histories as AAPOR does', () => {
    // Attempts ran out with nobody ever answering: unknown eligibility, not a non-contact.
    expect(finalDisposition(['NO_ANSWER', 'BUSY', 'NO_ANSWER'])).toBe('NO_ANSWER');
    expect(finalDisposition(['BUSY', 'BUSY'])).toBe('BUSY');
    expect(finalDisposition(['NO_ANSWER', 'ANSWERING_MACHINE'])).toBe('ANSWERING_MACHINE');
    // Someone asked to call back, then nothing: an eligible non-contact (2.20).
    expect(finalDisposition(['CALLBACK', 'NO_ANSWER', 'NO_ANSWER'])).toBe('NON_CONTACT');
    // A partial interview stays partial whatever came after it.
    expect(finalDisposition(['CALLBACK', 'PARTIAL', 'REFUSAL', 'NO_ANSWER'])).toBe('PARTIAL');
    // A refusal is not overwritten by the case expiring or its questionnaire closing.
    expect(finalDisposition(['REFUSAL'], 'EXPIRED')).toBe('REFUSAL');
    expect(finalDisposition(['NO_ANSWER'], 'FIELDWORK_CLOSED')).toBe('NO_ANSWER');
  });

  it('closes the usual histories of visits as AAPOR does', () => {
    // Nobody at home on every visit: an eligible non-contact (2.20), not a step on the way.
    expect(finalDisposition(['NOBODY_HOME', 'NOBODY_HOME'])).toBe('NON_CONTACT');
    // The person was away, then a refusal: the refusal.
    expect(finalDisposition(['NOBODY_HOME', 'RESPONDENT_UNAVAILABLE', 'REFUSAL'])).toBe('REFUSAL');
    // An address not a home is not eligible; one not found stays of unknown eligibility.
    expect(finalDisposition(['NOBODY_HOME', 'NOT_A_DWELLING'])).toBe('NOT_A_DWELLING');
    expect(finalDisposition(['ADDRESS_NOT_FOUND'], 'EXPIRED')).toBe('ADDRESS_NOT_FOUND');
    // A visit that found someone beats one that did not find the address.
    expect(finalDisposition(['ADDRESS_NOT_FOUND', 'NOBODY_HOME'])).toBe('NON_CONTACT');
  });
});

describe('interviewOutcome', () => {
  const t = { completeShare: 0.8, partialShare: 0.5 };
  it('classifies by the share of applicable questions answered', () => {
    expect(interviewOutcome({ applicable: 10, answered: 8 }, t, true)).toBe('COMPLETE');
    expect(interviewOutcome({ applicable: 10, answered: 7 }, t, true)).toBe('PARTIAL');
    expect(interviewOutcome({ applicable: 10, answered: 5 }, t, true)).toBe('PARTIAL');
    expect(interviewOutcome({ applicable: 10, answered: 4 }, t, true)).toBe('BREAK_OFF');
    // Nothing to answer on the path: all of it was answered.
    expect(interviewOutcome({ applicable: 0, answered: 0 }, t, true)).toBe('COMPLETE');
  });

  it('never calls complete an interview that stopped on the way', () => {
    expect(interviewOutcome({ applicable: 10, answered: 10 }, t, false)).toBe('PARTIAL');
    expect(interviewOutcome({ applicable: 10, answered: 2 }, t, false)).toBe('BREAK_OFF');
  });

  it('takes the thresholds from the project settings, refusing a partial above complete', () => {
    expect(projectSettings({}).outcomes).toEqual({
      completeShare: 0.8,
      partialShare: 0.5,
      eligibilityRate: null,
    });
    expect(OutcomeSettings.safeParse({ completeShare: 0.6, partialShare: 0.7 }).success).toBe(
      false,
    );
    const s = projectSettings({ outcomes: { completeShare: 0.9, partialShare: 0.3 } }).outcomes;
    expect(interviewOutcome({ applicable: 10, answered: 4 }, s, true)).toBe('PARTIAL');
  });
});
