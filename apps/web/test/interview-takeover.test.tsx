import 'fake-indexeddb/auto';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { household } from '@wansurvey/fixtures';
import { compile } from '@wansurvey/logic';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterviewPayload } from '../src/interview/useInterview.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('../src/api.js', async (orig) => ({
  ...(await orig<typeof import('../src/api.js')>()),
  api,
}));

const { useInterview } = await import('../src/interview/useInterview.js');
const { HeldElsewhereNotice } = await import('../src/interview/InterviewPage.js');
const { setDeviceUser, InterviewStore } = await import('../src/interview/store.js');
const { ConfirmHost } = await import('../src/ui/confirm.js');

const compiled = compile(household);
let n = 0;

/** The server's copy of an interview the phone holds, with one answer. */
const payload = (device: string, extra: Partial<InterviewPayload> = {}): InterviewPayload => ({
  interview: {
    id: 'iv-1',
    projectId: 'p-1',
    caseId: 'c-1',
    questionnaireId: 'q-1',
    version: 1,
    mode: 'CATI',
    language: 'es',
    status: 'in_progress',
    disposition: null,
    startedAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:05:00.000Z',
    state: { answers: { A1_CONSENT: 1 }, visited: ['A0_CONSENT_TEXT', 'A1_CONSENT'] },
    stateVersion: 1,
    ownState: false,
    activeMs: 1000,
    totalMs: 1000,
    deviceId: device,
    interviewer: 'Ana',
  },
  context: { case: { city: 'Lima' } },
  compiled,
  lastSeq: 0,
  serverTime: '2026-12-13T10:10:00.000Z',
  ...extra,
});

describe('an interview held by another device', () => {
  beforeEach(() => {
    // A user of its own: a fresh device (and its own id) for each test.
    setDeviceUser(`user-${++n}`);
    api.mockReset();
  });
  afterEach(() => setDeviceUser(null));

  it('opens read-only, writes nothing, and is worked here once taken over', async () => {
    const store = await InterviewStore.open();
    const me = await store.deviceId();
    store.close();
    let holder = 'web-phone';
    api.mockImplementation((path: string, init?: { method?: string; body?: unknown }) => {
      if (path === `/interviews/iv-1?deviceId=${me}`)
        return Promise.resolve(
          payload(
            holder,
            holder === me
              ? {}
              : { heldElsewhere: { lastSeenAt: '2026-12-13T10:05:00.000Z', refused: null } },
          ),
        );
      if (path === '/interviews/iv-1/takeover' && init?.method === 'POST') {
        expect(init.body).toEqual({ deviceId: me });
        holder = me;
        return Promise.resolve(payload(me));
      }
      if (path === '/interviews/sync') return Promise.resolve({ acks: {}, errors: {} });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const { result } = renderHook(() => useInterview('iv-1'));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    expect(result.current.elsewhere).toEqual({
      lastSeenAt: '2026-12-13T10:05:00.000Z',
      refused: null,
    });
    expect(result.current.session!.getAnswer('A1_CONSENT')).toBe(1);
    // Nothing recorded on this device for it (no "entered the question" to be refused).
    const look = await InterviewStore.open();
    expect(await look.pending('iv-1')).toEqual([]);
    look.close();
    expect(api).not.toHaveBeenCalledWith('/interviews/sync', expect.anything());

    await act(() => result.current.takeOver());
    await waitFor(() => expect(result.current.elsewhere).toBeNull());
    expect(api).toHaveBeenCalledWith('/interviews/iv-1/takeover', expect.anything());
    expect(result.current.session!.getAnswer('A1_CONSENT')).toBe(1);
    // Now it is this device's: entering the question is recorded here, to be sent.
    await waitFor(async () => {
      const after = await InterviewStore.open();
      const ops = await after.pending('iv-1');
      after.close();
      expect(ops.length).toBeGreaterThan(0);
    });
  });
});

describe('the notice of an interview held elsewhere', () => {
  it('asks before continuing here, saying what happens to the other copy', async () => {
    const user = userEvent.setup();
    const onTakeOver = vi.fn(() => Promise.resolve());
    render(
      <>
        <HeldElsewhereNotice
          held={{ lastSeenAt: null, refused: null }}
          place="Calls"
          onTakeOver={onTakeOver}
          onBack={() => {}}
        />
        <ConfirmHost />
      </>,
    );
    expect(screen.getByRole('alert').textContent).toBe('This interview is open on another device');
    await user.click(screen.getByRole('button', { name: 'Continue on this device' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Continue the interview on this device?',
    });
    expect(dialog.textContent).toContain('The other copy stops saving');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onTakeOver).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Continue on this device' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Continue on this device',
      }),
    );
    expect(onTakeOver).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Back to Calls' })).toBeTruthy();
  });

  it('offers no takeover off a device the case is downloaded to, and says what to do', () => {
    render(
      <HeldElsewhereNotice
        held={{ lastSeenAt: null, refused: 'CHECKED_OUT_ELSEWHERE' }}
        place="My device"
        onTakeOver={() => Promise.resolve()}
        onBack={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Continue on this device' })).toBeNull();
    expect(screen.getByTestId('held-elsewhere-refused').textContent).toContain(
      'remove the case from that device (My device)',
    );
  });
});
