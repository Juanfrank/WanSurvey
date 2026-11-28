import { describe, expect, it } from 'vitest';
import {
  addPeriod,
  CaseExpiry,
  caseDueAt,
  caseExpiryHours,
  caseExpiryOf,
  FieldworkSettings,
  projectSettings,
} from '../src/index.js';

const LIMA = 'America/Lima'; // UTC-5 all year
const MADRID = 'Europe/Madrid'; // summer time from 29 March 2026, winter from 25 October
const NY = 'America/New_York'; // winter time from 1 November 2026

const rule = (v: Partial<CaseExpiry>) => CaseExpiry.parse(v);
const iso = (d: Date | null) => d?.toISOString() ?? null;
const at = (s: string) => new Date(s);

describe('case deadline: days', () => {
  // Monday 9 March 2026, 10:00 in Lima.
  const monday10 = at('2026-03-09T15:00:00Z');

  it('counts calendar days to the same time, or to the end of the last day', () => {
    expect(iso(addPeriod(monday10, rule({ amount: 2 }), LIMA))).toBe('2026-03-11T15:00:00.000Z');
    // Without the time: Wednesday 23:59:59 in Lima.
    expect(iso(addPeriod(monday10, rule({ amount: 2, exactTime: false }), LIMA))).toBe(
      '2026-03-12T04:59:59.000Z',
    );
  });

  it('keeps the seconds of the start with the exact time', () => {
    expect(iso(addPeriod(at('2026-03-09T15:00:37.250Z'), rule({ amount: 1 }), LIMA))).toBe(
      '2026-03-10T15:00:37.250Z',
    );
  });

  it('keeps the wall-clock time across a change to summer time and back', () => {
    // Saturday 28 March, 10:00 CET (UTC+1) → Sunday 10:00 CEST (UTC+2): 23 real hours.
    expect(iso(addPeriod(at('2026-03-28T09:00:00Z'), rule({ amount: 1 }), MADRID))).toBe(
      '2026-03-29T08:00:00.000Z',
    );
    // Saturday 31 October, 10:00 EDT → Sunday 10:00 EST: 25 real hours.
    expect(iso(addPeriod(at('2026-10-31T14:00:00Z'), rule({ amount: 1 }), NY))).toBe(
      '2026-11-01T15:00:00.000Z',
    );
    // The end of that Sunday: Monday 00:00 EST less a second.
    expect(
      iso(addPeriod(at('2026-10-31T14:00:00Z'), rule({ amount: 1, exactTime: false }), NY)),
    ).toBe('2026-11-02T04:59:59.000Z');
  });

  it('skips weekends with business days', () => {
    // Friday 13 March, 10:00 + 1 business day: Monday 10:00.
    const friday10 = at('2026-03-13T15:00:00Z');
    const biz = { dayKind: 'business' as const, amount: 1 };
    expect(iso(addPeriod(friday10, rule(biz), LIMA))).toBe('2026-03-16T15:00:00.000Z');
    expect(iso(addPeriod(friday10, rule({ ...biz, exactTime: false }), LIMA))).toBe(
      '2026-03-17T04:59:59.000Z',
    );
    // Monday + 5 business days: the next Monday.
    expect(iso(addPeriod(monday10, rule({ ...biz, amount: 5 }), LIMA))).toBe(
      '2026-03-16T15:00:00.000Z',
    );
  });

  it('skips the holidays of the project', () => {
    const friday10 = at('2026-03-13T15:00:00Z');
    const r = rule({ dayKind: 'business', amount: 1, holidays: ['2026-03-16'] });
    expect(iso(addPeriod(friday10, r, LIMA))).toBe('2026-03-17T15:00:00.000Z');
    // A holiday on a calendar-day project changes nothing.
    expect(iso(addPeriod(friday10, rule({ amount: 1, holidays: ['2026-03-14'] }), LIMA))).toBe(
      '2026-03-14T15:00:00.000Z',
    );
  });

  it('starts at the next business day when the start falls on a day that does not count', () => {
    // Saturday 14 March 10:00 + 1 business day: the end of Monday.
    const saturday = at('2026-03-14T15:00:00Z');
    const r = { dayKind: 'business' as const, amount: 1 };
    expect(iso(addPeriod(saturday, rule(r), LIMA))).toBe('2026-03-17T04:59:59.000Z');
    expect(iso(addPeriod(saturday, rule({ ...r, exactTime: false }), LIMA))).toBe(
      '2026-03-17T04:59:59.000Z',
    );
  });
});

describe('case deadline: hours', () => {
  it('counts real hours on calendar days, also across a change of clock', () => {
    expect(
      iso(addPeriod(at('2026-03-09T15:00:00Z'), rule({ amount: 48, unit: 'hours' }), LIMA)),
    ).toBe('2026-03-11T15:00:00.000Z');
    // 24 hours from Saturday 10:00 CET is Sunday 11:00 CEST.
    expect(
      iso(addPeriod(at('2026-03-28T09:00:00Z'), rule({ amount: 24, unit: 'hours' }), MADRID)),
    ).toBe('2026-03-29T09:00:00.000Z');
  });

  it('counts only the hours of business days', () => {
    // Friday 13 March 18:00 + 12 business hours: 6 on Friday, Monday 06:00.
    const friday18 = at('2026-03-13T23:00:00Z');
    const r = { unit: 'hours' as const, dayKind: 'business' as const };
    expect(iso(addPeriod(friday18, rule({ ...r, amount: 12 }), LIMA))).toBe(
      '2026-03-16T11:00:00.000Z',
    );
    // Exactly the hours left on Friday: its midnight.
    expect(iso(addPeriod(friday18, rule({ ...r, amount: 6 }), LIMA))).toBe(
      '2026-03-14T05:00:00.000Z',
    );
    // With Monday a holiday: Tuesday 06:00.
    expect(
      iso(addPeriod(friday18, rule({ ...r, amount: 12, holidays: ['2026-03-16'] }), LIMA)),
    ).toBe('2026-03-17T11:00:00.000Z');
    // Started on a Sunday: counting starts on Monday at 00:00.
    expect(iso(addPeriod(at('2026-03-15T15:00:00Z'), rule({ ...r, amount: 10 }), LIMA))).toBe(
      '2026-03-16T15:00:00.000Z',
    );
  });

  it('counts business hours across a change to summer time', () => {
    // Friday 27 March 20:00 CET + 6 business hours: 4 on Friday, 2 from Monday 00:00 CEST.
    expect(
      iso(
        addPeriod(
          at('2026-03-27T19:00:00Z'),
          rule({ amount: 6, unit: 'hours', dayKind: 'business' }),
          MADRID,
        ),
      ),
    ).toBe('2026-03-30T00:00:00.000Z');
  });

  it('ignores the time-of-day switch with hours', () => {
    expect(
      iso(
        addPeriod(
          at('2026-03-09T15:00:00Z'),
          rule({ amount: 5, unit: 'hours', exactTime: false }),
          LIMA,
        ),
      ),
    ).toBe('2026-03-09T20:00:00.000Z');
  });
});

describe('case deadline: starting points', () => {
  const facts = {
    assignedAt: at('2026-03-10T15:00:00Z'),
    addedAt: at('2026-03-02T15:00:00Z'),
  };

  it('counts from the assignment, and has none without one', () => {
    const r = rule({ from: 'assigned', amount: 2 });
    expect(iso(caseDueAt(r, LIMA, facts))).toBe('2026-03-12T15:00:00.000Z');
    expect(caseDueAt(r, LIMA, { ...facts, assignedAt: null })).toBeNull();
  });

  it('counts from when the case was added, whoever holds it', () => {
    const r = rule({ from: 'added', amount: 2 });
    expect(iso(caseDueAt(r, LIMA, facts))).toBe('2026-03-04T15:00:00.000Z');
    expect(iso(caseDueAt(r, LIMA, { ...facts, assignedAt: null }))).toBe(
      '2026-03-04T15:00:00.000Z',
    );
  });

  it('counts from a date of the project, the same for every case', () => {
    // From 10 March (its start), 5 days, to the end of the day: 15 March 23:59:59 in Lima.
    const r = rule({ from: 'date', fromDate: '2026-03-10', amount: 5, exactTime: false });
    expect(iso(caseDueAt(r, LIMA, facts))).toBe('2026-03-16T04:59:59.000Z');
    expect(iso(caseDueAt(r, LIMA, { assignedAt: null, addedAt: null }))).toBe(
      '2026-03-16T04:59:59.000Z',
    );
    const timed = rule({ from: 'date', fromDate: '2026-03-10', fromTime: '08:30', amount: 2 });
    expect(iso(caseDueAt(timed, LIMA, facts))).toBe('2026-03-12T13:30:00.000Z');
  });

  it('is due at a fixed deadline, at its time or the end of its day', () => {
    expect(iso(caseDueAt(rule({ from: 'deadline', fromDate: '2026-03-20' }), LIMA, facts))).toBe(
      '2026-03-21T04:59:59.000Z',
    );
    expect(
      iso(
        caseDueAt(
          rule({ from: 'deadline', fromDate: '2026-03-20', fromTime: '18:00' }),
          LIMA,
          facts,
        ),
      ),
    ).toBe('2026-03-20T23:00:00.000Z');
  });

  it('gives a reopened case the same period from its reopening', () => {
    const restartedAt = at('2026-03-20T15:00:00Z');
    expect(
      iso(caseDueAt(rule({ from: 'added', amount: 2 }), LIMA, { ...facts, restartedAt })),
    ).toBe('2026-03-22T15:00:00.000Z');
    expect(
      iso(
        caseDueAt(rule({ from: 'date', fromDate: '2026-03-01', amount: 3 }), LIMA, {
          ...facts,
          restartedAt,
        }),
      ),
    ).toBe('2026-03-23T15:00:00.000Z');
    // Reopened before the project's date: from the date all the same.
    expect(
      iso(
        caseDueAt(rule({ from: 'date', fromDate: '2026-03-25', amount: 3 }), LIMA, {
          ...facts,
          restartedAt,
        }),
      ),
    ).toBe('2026-03-28T05:00:00.000Z');
    // A fixed deadline still ahead stays; one already passed leaves the case without one.
    const deadline = rule({ from: 'deadline', fromDate: '2026-03-25' });
    expect(iso(caseDueAt(deadline, LIMA, { ...facts, restartedAt }))).toBe(
      '2026-03-26T04:59:59.000Z',
    );
    expect(
      caseDueAt(deadline, LIMA, { ...facts, restartedAt: at('2026-03-27T00:00:00Z') }),
    ).toBeNull();
  });
});

describe('case deadline: settings', () => {
  it('reads the older settings as hours from the assignment, as before', () => {
    const f = FieldworkSettings.parse({ caseExpiryHours: 48 });
    expect(caseExpiryOf(f)).toMatchObject({ from: 'assigned', amount: 48, unit: 'hours' });
    expect(caseExpiryOf(FieldworkSettings.parse({ caseExpiryDays: 7 }))).toMatchObject({
      from: 'assigned',
      amount: 168,
      unit: 'hours',
      dayKind: 'calendar',
    });
    // Hours win over days, and the new setting over both.
    expect(caseExpiryOf({ caseExpiryDays: 30, caseExpiryHours: 48 })?.amount).toBe(48);
    const both = FieldworkSettings.parse({
      caseExpiryHours: 48,
      caseExpiry: { from: 'added', amount: 3 },
    });
    expect(caseExpiryOf(both)).toMatchObject({ from: 'added', amount: 3, unit: 'days' });
    expect(caseExpiryOf(FieldworkSettings.parse({}))).toBeNull();
    expect(projectSettings({}).fieldwork.caseExpiry).toBeNull();
  });

  it('gives plain hours only when the deadline is hours from the assignment', () => {
    expect(caseExpiryHours({ caseExpiryDays: 2, caseExpiryHours: null })).toBe(48);
    expect(
      caseExpiryHours({
        caseExpiryDays: null,
        caseExpiryHours: null,
        caseExpiry: rule({ amount: 2, unit: 'days' }),
      }),
    ).toBeNull();
    expect(
      caseExpiryHours({
        caseExpiryDays: null,
        caseExpiryHours: null,
        caseExpiry: rule({ amount: 36, unit: 'hours' }),
      }),
    ).toBe(36);
  });

  it('checks the rule', () => {
    expect(CaseExpiry.safeParse({ from: 'date', amount: 2 }).success).toBe(false);
    expect(CaseExpiry.safeParse({ from: 'deadline' }).success).toBe(false);
    expect(
      CaseExpiry.safeParse({ from: 'deadline', fromDate: '2026-03-01', amount: 0 }).success,
    ).toBe(true);
    expect(CaseExpiry.safeParse({ from: 'added', amount: 0 }).success).toBe(false);
    expect(CaseExpiry.safeParse({ amount: 3651, unit: 'days' }).success).toBe(false);
    expect(CaseExpiry.safeParse({ amount: 3651, unit: 'hours' }).success).toBe(true);
    expect(CaseExpiry.safeParse({ holidays: ['16/03/2026'] }).success).toBe(false);
    expect(CaseExpiry.safeParse({ fromTime: '25:00' }).success).toBe(false);
  });
});
