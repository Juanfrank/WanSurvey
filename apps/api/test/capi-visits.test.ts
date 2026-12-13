import { describe, expect, it } from 'vitest';
import { decideVisit } from '../src/capi/visits.js';

const at = new Date('2026-12-14T15:00:00.000Z');
const visit = (over: Partial<Parameters<typeof decideVisit>[0]> = {}) =>
  decideVisit({
    outcome: 'nobody_home',
    appointmentAt: null,
    visitsBefore: 0,
    maxVisits: 3,
    history: [],
    ...over,
  });

describe('a visit without an interview', () => {
  it('leaves the case open for another visit while visits remain', () => {
    expect(visit()).toEqual({
      disposition: 'NOBODY_HOME',
      final: false,
      exhausted: false,
      caseDisposition: 'NOBODY_HOME',
      nextContactAt: null,
    });
    expect(visit({ outcome: 'respondent_away', visitsBefore: 1 })).toMatchObject({
      final: false,
      caseDisposition: 'RESPONDENT_UNAVAILABLE',
    });
  });

  it('closes the case on the last allowed visit, with the final disposition of its history', () => {
    // Nobody at home three times: an eligible non-contact (2.20).
    expect(visit({ visitsBefore: 2, history: ['NOBODY_HOME', 'NOBODY_HOME'] })).toEqual({
      disposition: 'NOBODY_HOME',
      final: true,
      exhausted: true,
      caseDisposition: 'NON_CONTACT',
      nextContactAt: null,
    });
    // An earlier partial interview is not overwritten by nobody at home now.
    expect(visit({ visitsBefore: 2, history: ['PARTIAL', 'NOBODY_HOME'] })).toMatchObject({
      final: true,
      caseDisposition: 'PARTIAL',
    });
    // The project allows one visit.
    expect(visit({ maxVisits: 1 })).toMatchObject({ final: true, exhausted: true });
  });

  it('closes the case at once on a refusal, a language barrier or an address not to visit', () => {
    expect(visit({ outcome: 'refusal' })).toMatchObject({
      final: true,
      exhausted: false,
      caseDisposition: 'REFUSAL',
    });
    expect(visit({ outcome: 'language_barrier' })).toMatchObject({
      final: true,
      caseDisposition: 'LANGUAGE_BARRIER',
    });
    expect(visit({ outcome: 'not_a_dwelling', history: ['NOBODY_HOME'] })).toMatchObject({
      final: true,
      caseDisposition: 'NOT_A_DWELLING',
    });
    // Not found now, but a refusal at an earlier visit: the refusal.
    expect(visit({ outcome: 'address_not_found', history: ['REFUSAL'] })).toMatchObject({
      final: true,
      caseDisposition: 'REFUSAL',
    });
  });

  it('keeps an appointment open, even past the visits allowed, until its time', () => {
    expect(visit({ outcome: 'appointment', appointmentAt: at, visitsBefore: 5 })).toEqual({
      disposition: 'RESPONDENT_UNAVAILABLE',
      final: false,
      exhausted: false,
      caseDisposition: 'RESPONDENT_UNAVAILABLE',
      nextContactAt: at,
    });
    // Someone away with a time to come back: booked while visits remain.
    expect(visit({ outcome: 'respondent_away', appointmentAt: at })).toMatchObject({
      nextContactAt: at,
    });
    // On the last visit it closes as an eligible non-contact, and no visit is booked.
    expect(visit({ outcome: 'respondent_away', appointmentAt: at, visitsBefore: 2 })).toMatchObject(
      { final: true, caseDisposition: 'NON_CONTACT', nextContactAt: null },
    );
  });
});
