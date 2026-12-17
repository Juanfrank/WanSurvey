import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/common/auth-context.js';
import type { CawiTx } from '../src/cawi/cawi-repo.js';
import { CawiWaves } from '../src/cawi/cawi-waves.service.js';
import { InstallationSettings } from '../src/settings/installation-settings.service.js';

type Channel = 'email' | 'sms' | 'links';

/**
 * A wave service over an in-memory transaction: the cases its rule could match and their
 * contacts, with what it writes recorded.
 */
function setup(
  channel: Channel,
  opts: {
    filter?: string | null;
    cases?: { id: string; sample: Record<string, unknown> }[];
    contacts?: { caseId: string; value: string; type: 'email' | 'phone' }[];
  } = {},
) {
  const cases = opts.cases ?? [];
  const contacts = opts.contacts ?? [];
  const status: string[] = [];
  const inserted: unknown[][] = [];
  const t = {
    waveChannel: vi.fn(async () => channel),
    lockWave: vi.fn(async () => ({
      id: 'w1',
      status: 'draft',
      questionnaireId: 'q1',
      filter: opts.filter ?? null,
      reminderDays: [],
    })),
    waveCandidates: vi.fn(async () => cases.map((c) => ({ id: c.id, sample: c.sample }))),
    emailContacts: vi.fn(async (ids: string[]) =>
      contacts
        .filter((c) => c.type === 'email' && ids.includes(c.caseId))
        .map((c, i) => ({ id: `e${i}`, caseId: c.caseId, value: c.value, consent: {} })),
    ),
    phoneContacts: vi.fn(async (ids: string[]) =>
      contacts
        .filter((c) => c.type === 'phone' && ids.includes(c.caseId))
        .map((c, i) => ({ id: `p${i}`, caseId: c.caseId, value: c.value, consent: {} })),
    ),
    suppressedHashes: vi.fn(async () => new Set<string>()),
    insertInvitations: vi.fn(async (rows: unknown[]) => void inserted.push(rows)),
    setWaveStatus: vi.fn(async (_id: string, s: string) => void status.push(s)),
  } as unknown as CawiTx;
  const casesService = {
    settings: vi.fn(async () => ({ cawi: { lawfulBasis: 'consent' } })),
    pii: { read: (r: { sample: Record<string, unknown> }) => r.sample },
    events: vi.fn(async () => undefined),
  };
  const runtime = {
    latestVersion: vi.fn(async () => ({
      compiled: { questionnaire: { languages: ['es'], defaultLanguage: 'es' } },
    })),
  };
  const config = {
    NODE_ENV: 'test',
    SMS_PROVIDER: 'memory',
    SMS_CONFIRM_ABOVE: 1000,
    SMS_PRICE_PER_SEGMENT: 0.05,
  };
  const links = { newToken: () => ({ tokenHash: 'h', tokenEnc: 'e' }) };
  const svc = new CawiWaves(
    casesService as never,
    runtime as never,
    config as never,
    links as never,
    {} as never,
    InstallationSettings.of(config as never),
  );
  const ctx = { userId: 'u1' } as AuthContext;
  return { svc, t, ctx, status, inserted };
}

async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(BadRequestException);
  return (e as BadRequestException).getResponse() as {
    code: string;
    message: string;
    matched: number;
    skipped: Record<string, number>;
  };
}

describe('a wave that would reach nobody', () => {
  for (const channel of ['email', 'sms', 'links'] as const)
    it(`is refused and stays a draft when no case matches its rule (${channel})`, async () => {
      const { svc, t, ctx, status, inserted } = setup(channel, {
        filter: 'case.lot == "none"',
        cases: [{ id: 'c1', sample: { lot: 'A' } }],
        contacts: [
          { caseId: 'c1', value: 'a@example.org', type: 'email' },
          { caseId: 'c1', value: '+51987654321', type: 'phone' },
        ],
      });
      const r = await refusal(svc.sendWave(t, ctx, 'p1', 'w1', true));
      expect(r.code).toBe('NO_RECIPIENTS');
      expect(r.matched).toBe(0);
      expect(r.message).toMatch(/No case matches/);
      expect(status).toEqual([]);
      expect(inserted).toEqual([]);
    });

  it('is refused when the cases it matches have no address to write to (email)', async () => {
    const { svc, t, ctx, status } = setup('email', { cases: [{ id: 'c1', sample: {} }] });
    const r = await refusal(svc.sendWave(t, ctx, 'p1', 'w1'));
    expect(r).toMatchObject({ code: 'NO_RECIPIENTS', matched: 1, skipped: { noEmail: 1 } });
    expect(status).toEqual([]);
  });

  it('is refused when the cases it matches have no valid number (sms)', async () => {
    const { svc, t, ctx, status } = setup('sms', {
      cases: [{ id: 'c1', sample: {} }],
      contacts: [{ caseId: 'c1', value: '987654321', type: 'phone' }],
    });
    const r = await refusal(svc.sendWave(t, ctx, 'p1', 'w1', true));
    expect(r).toMatchObject({ code: 'NO_RECIPIENTS', matched: 1, skipped: { badNumber: 1 } });
    expect(status).toEqual([]);
  });

  it('is sent as before when someone is reached', async () => {
    const email = setup('email', {
      cases: [{ id: 'c1', sample: {} }],
      contacts: [{ caseId: 'c1', value: 'a@example.org', type: 'email' }],
    });
    expect(await email.svc.sendWave(email.t, email.ctx, 'p1', 'w1')).toMatchObject({ queued: 1 });
    expect(email.status).toEqual(['sending']);
    const links = setup('links', { cases: [{ id: 'c1', sample: {} }] });
    expect(await links.svc.sendWave(links.t, links.ctx, 'p1', 'w1')).toMatchObject({ links: 1 });
    expect(links.status).toEqual(['sent']);
  });
});
