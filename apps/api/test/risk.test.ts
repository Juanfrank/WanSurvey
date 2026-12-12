import { compile } from '@wansurvey/logic';
import { Questionnaire, RiskSettings } from '@wansurvey/schema';
import { describe, expect, it } from 'vitest';
import {
  answerLeaves,
  farFromAddress,
  fixOf,
  MIN_COMPARED,
  nearDuplicate,
  MAX_FIX_ACCURACY_METRES,
  positionMoved,
  medianDwell,
  metresBetween,
  positionCluster,
  riskOf,
  shortPages,
} from '../src/review/risk.js';

const cfg = RiskSettings.parse({});
const here = { lat: -12.0464, lng: -77.0428 };
/** About 11 m north per 0.0001 degree of latitude. */
const north = (m: number) => ({ lat: here.lat + m / 111_195, lng: here.lng });

describe('fraud-risk signals', () => {
  it('measures distance on the sphere', () => {
    expect(metresBetween(here, here)).toBe(0);
    expect(Math.abs(metresBetween(here, north(500)) - 500)).toBeLessThan(3);
  });

  it('flags a position cluster only from the configured number of interviews', () => {
    const near = [north(10), north(20), north(30)];
    expect(positionCluster(here, near.slice(0, 2), cfg)).toBeUndefined();
    expect(positionCluster(here, near, cfg)).toEqual({ interviews: 4, metres: 50 });
    expect(positionCluster(here, [north(500), north(900), north(1200)], cfg)).toBeUndefined();
  });

  it('flags distance from the address only when configured', () => {
    expect(farFromAddress(here, north(900), cfg)).toBeUndefined();
    const on = { ...cfg, farFromAddressMetres: 300 };
    expect(farFromAddress(here, north(900), on)?.metres).toBeGreaterThan(800);
    expect(farFromAddress(here, north(100), on)).toBeUndefined();
    expect(farFromAddress(here, null, on)).toBeUndefined();
  });

  it('uses only fixes the device reports as precise', () => {
    const payload = { when: 'start', ...here };
    expect(fixOf(payload, 'start')).toEqual(here);
    expect(fixOf({ ...payload, accuracy: 30 }, 'start')).toEqual({ ...here, accuracy: 30 });
    expect(fixOf({ ...payload, accuracy: 30 }, 'end')).toBeNull();
    expect(fixOf({ ...payload, accuracy: MAX_FIX_ACCURACY_METRES + 1 }, 'start')).toBeNull();
    expect(fixOf({ when: 'start', error: 'denied' }, 'start')).toBeNull();
    expect(fixOf(null, 'start')).toBeNull();
  });

  it('compares start and end, beyond what their accuracies explain', () => {
    expect(positionMoved(here, north(900), cfg)?.metres).toBeGreaterThan(890);
    expect(positionMoved(here, north(300), cfg)).toBeUndefined();
    // 900 m apart, but each point is only known to 250 m: 400 m are certain, under 500.
    expect(
      positionMoved({ ...here, accuracy: 250 }, { ...north(900), accuracy: 250 }, cfg),
    ).toBeUndefined();
    expect(positionMoved(here, null, cfg)).toBeUndefined();
    expect(positionMoved(here, north(900), { movedMetres: null })).toBeUndefined();
    // The address: the nearer of the start and the end counts.
    const on = { ...cfg, farFromAddressMetres: 300 };
    expect(farFromAddress([north(900), north(100)], here, on)).toBeUndefined();
    expect(farFromAddress([north(900), north(800)], here, on)?.metres).toBeGreaterThan(790);
    expect(farFromAddress({ ...north(380), accuracy: 90 }, here, on)).toBeUndefined();
  });

  it('flags interviews whose questions were answered far faster than the median', () => {
    const medians = medianDwell(
      ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'].flatMap((key) =>
        [4000, 5000, 6000].map((ms) => ({ key, ms })),
      ),
    );
    const fast = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'].map((key) => ({ key, ms: 600 }));
    expect(shortPages(fast, medians, cfg)).toEqual({ short: 5, of: 5 });
    const normal = fast.map((f) => ({ ...f, ms: 5000 }));
    expect(shortPages(normal, medians, cfg)).toBeUndefined();
    // Too few timed questions, or no usable median, say nothing.
    expect(shortPages(fast.slice(0, 3), medians, cfg)).toBeUndefined();
    expect(shortPages(fast, new Map(), cfg)).toBeUndefined();
    // Roster instances count by their variable name.
    expect(medianDwell([{ key: 'HH[2].AGE', ms: 3000 }]).get('AGE')).toBe(3000);
  });

  it('finds the interview of the same interviewer whose answers match most', () => {
    const es = (text: string) => ({ es: text });
    const opts = [1, 2, 3, 4].map((code) => ({ code, label: es(String(code)) }));
    const compiled = compile(
      Questionnaire.parse({
        id: 'DUP',
        title: es('Dup'),
        defaultLanguage: 'es',
        languages: ['es'],
        sections: [
          {
            id: 'S',
            title: es('S'),
            items: [
              ...Array.from({ length: 16 }, (_, k) => ({
                kind: 'question',
                id: `Q${k + 1}`,
                name: `Q${k + 1}`,
                type: 'single',
                text: es('?'),
                options: opts,
              })),
              { kind: 'question', id: 'NAME', name: 'NAME', type: 'text', text: es('?') },
              {
                kind: 'question',
                id: 'G',
                name: 'G',
                type: 'grid',
                text: es('?'),
                options: opts,
                rows: ['a', 'b'].map((code) => ({ code, label: es(code) })),
              },
              {
                kind: 'roster',
                id: 'HH',
                name: 'HH',
                title: es('HH'),
                count: { type: 'open', max: 5 },
                items: [
                  { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: es('?') },
                ],
              },
            ],
          },
        ],
      }),
    );
    const base: Record<string, unknown> = Object.fromEntries(
      Array.from({ length: 16 }, (_, k) => [`Q${k + 1}`, (k % 4) + 1]),
    );
    const mine = answerLeaves(compiled, {
      ...base,
      NAME: 'Rosa',
      G: { a: 1, b: { $special: 'DK' } },
      HH: [{ AGE: 40 }, { AGE: 12 }],
    });
    // Closed answers per question, grid row and roster row; open texts are left out.
    expect(mine.size).toBe(20);
    expect(mine.get('HH[2].AGE')).toBe('12');
    expect(mine.get('G.b')).toBe('{"$special":"DK"}');
    expect(mine.has('NAME')).toBe(false);
    const leaves = (changes: Record<string, unknown>) =>
      answerLeaves(compiled, {
        ...base,
        G: { a: 1, b: { $special: 'DK' } },
        HH: [{ AGE: 40 }, { AGE: 12 }],
        ...changes,
      });
    // 18 of 20 the same is 90%; 17 of 20 is exactly 85%, not above.
    const close = { id: 'b', leaves: leaves({ Q1: 4, Q2: 4, NAME: 'Luis' }) };
    const far = { id: 'c', leaves: leaves({ Q1: 4, Q2: 4, Q3: 4 }) };
    expect(nearDuplicate(mine, [far, close], cfg)).toEqual({ percent: 90, of: 20, interview: 'b' });
    expect(nearDuplicate(mine, [far], cfg)).toBeUndefined();
    // A question answered in one interview only counts as a difference.
    const more = { id: 'd', leaves: leaves({ HH: [{ AGE: 40 }, { AGE: 12 }, { AGE: 9 }] }) };
    expect(nearDuplicate(mine, [more], cfg)).toEqual({ percent: 95.2, of: 21, interview: 'd' });
    // Too few questions compared say nothing, and 100 turns the check off.
    const few = new Map([...mine].slice(0, MIN_COMPARED - 1));
    expect(nearDuplicate(few, [{ id: 'e', leaves: few }], cfg)).toBeUndefined();
    expect(nearDuplicate(mine, [close], { nearDuplicatePercent: 100 })).toBeUndefined();
  });

  it('adds the weights of the fired signals only', () => {
    expect(riskOf({}, cfg.weights)).toBe(0);
    expect(riskOf({ otherText: 3, warningsOverridden: 2 }, cfg.weights)).toBe(0);
    expect(
      riskOf(
        {
          speeding: 800,
          shortPages: { short: 4, of: 5 },
          positionCluster: { interviews: 4, metres: 50 },
        },
        cfg.weights,
      ),
    ).toBe(30 + 25 + 35);
  });
});
