import { describe, expect, it } from 'vitest';
import {
  DISPOSITIONS,
  needsVisitTime,
  projectSettings,
  takesVisitTime,
  VISIT_DISPOSITION,
  VISIT_OUTCOMES,
  visitClosesCase,
} from '../src/index.js';

describe('visit outcomes', () => {
  it('give each outcome an AAPOR disposition', () => {
    for (const o of VISIT_OUTCOMES) expect(DISPOSITIONS[VISIT_DISPOSITION[o]]).toBeDefined();
  });

  it('close the case on a refusal, a language barrier or an address not to be visited', () => {
    expect(VISIT_OUTCOMES.filter(visitClosesCase)).toEqual([
      'refusal',
      'language_barrier',
      'address_not_found',
      'not_a_dwelling',
    ]);
  });

  it('ask the time of an appointment, and take one when the person is away', () => {
    expect(VISIT_OUTCOMES.filter(needsVisitTime)).toEqual(['appointment']);
    expect(VISIT_OUTCOMES.filter(takesVisitTime)).toEqual(['respondent_away', 'appointment']);
  });

  it('allow three visits unless the project says otherwise', () => {
    expect(projectSettings({}).capi.maxVisits).toBe(3);
    expect(projectSettings({ capi: { maxVisits: 5 } }).capi.maxVisits).toBe(5);
  });
});
