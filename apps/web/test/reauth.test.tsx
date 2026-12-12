import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setReauthHandler } from '../src/api.js';
import { ReauthDonePage, ReauthHost, REAUTH_CHANNEL } from '../src/ui/reauth.js';

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const refused = (method: 'password' | 'microsoft') =>
  json(403, { code: 'REAUTH_REQUIRED', message: 'Sign in again to do this', method });
const sent = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.map(([url, init]) => `${(init as RequestInit).method} ${String(url)}`);

function host(totpEnabled = false) {
  const qc = new QueryClient();
  qc.setQueryData(['me'], { user: { totpEnabled } });
  return render(
    <QueryClientProvider client={qc}>
      <ReauthHost />
    </QueryClientProvider>,
  );
}

describe('signing in again before a sensitive action', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('without anybody to ask, the refusal is the caller’s', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(refused('password')));
    await expect(api('/api-keys', { method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'REAUTH_REQUIRED',
    });
  });

  it('sends the action once more after the person signed in again, and not when they gave up', async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(refused('password'))
      .mockResolvedValueOnce(json(201, { id: 'k1' }))
      .mockResolvedValueOnce(refused('password'));
    vi.stubGlobal('fetch', f);
    const answers = [true, false];
    const off = setReauthHandler(async () => answers.shift()!);
    try {
      await expect(api('/api-keys', { method: 'POST', body: {} })).resolves.toEqual({ id: 'k1' });
      expect(sent(f)).toEqual(['POST /api/v1/api-keys', 'POST /api/v1/api-keys']);
      await expect(api('/api-keys', { method: 'POST', body: {} })).rejects.toBeInstanceOf(ApiError);
      expect(f).toHaveBeenCalledTimes(3);
    } finally {
      off();
    }
  });

  it('asks the password (and the code, for an account that has one) in a dialog, then goes on', async () => {
    const user = userEvent.setup();
    const f = vi
      .fn()
      .mockResolvedValueOnce(refused('password'))
      .mockResolvedValueOnce(json(401, { code: 'INVALID_CREDENTIALS', message: 'no' }))
      .mockResolvedValueOnce(json(204, null))
      .mockResolvedValueOnce(json(200, { saved: true }));
    vi.stubGlobal('fetch', f);
    host(true);
    const done = api('/tenant/roles', { method: 'PUT', body: {} });
    const dialog = await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.type(screen.getByLabelText('Authentication code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('The e-mail or password is not correct.')).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
    await user.clear(screen.getByLabelText('Password'));
    await user.type(screen.getByLabelText('Password'), 'right one');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await expect(done).resolves.toEqual({ saved: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent(f)).toEqual([
      'PUT /api/v1/tenant/roles',
      'POST /api/v1/auth/reauth',
      'POST /api/v1/auth/reauth',
      'PUT /api/v1/tenant/roles',
    ]);
    expect(JSON.parse(String((f.mock.calls[2]![1] as RequestInit).body))).toEqual({
      password: 'right one',
      code: '123456',
    });
  });

  it('cancelled, the action fails as it was refused', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(refused('password')));
    host();
    // Caught at once: the refusal comes while the test is still clicking.
    const done = api('/tenant/roles', { method: 'PUT', body: {} }).catch((e: unknown) => e);
    await screen.findByRole('dialog', { name: 'Confirm it is you' });
    // No code field for an account without one.
    expect(screen.queryByLabelText('Authentication code')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await done).toMatchObject({ code: 'REAUTH_REQUIRED' });
  });

  it('sends a Microsoft session to Microsoft in a window, and goes on when that window says it is done', async () => {
    const user = userEvent.setup();
    const f = vi
      .fn()
      .mockResolvedValueOnce(refused('microsoft'))
      .mockResolvedValueOnce(json(200, { ok: true }));
    vi.stubGlobal('fetch', f);
    const open = vi.fn().mockReturnValue({} as Window);
    vi.stubGlobal('open', open);
    host();
    const done = api('/tenant/sso', { method: 'PUT', body: {} });
    await screen.findByRole('dialog', { name: 'Confirm it is you' });
    await user.click(screen.getByRole('button', { name: 'Continue with Microsoft' }));
    expect(open).toHaveBeenCalledWith(
      '/api/v1/auth/sso/reauth?returnTo=%2Freauth-done',
      'wansurvey-reauth',
      expect.any(String),
    );
    // A failure first: said in the dialog, which stays.
    const channel = new BroadcastChannel(REAUTH_CHANNEL);
    channel.postMessage({ type: 'reauth', ok: false, error: 'reauth_wrong_account' });
    expect(
      await screen.findByText('You signed in with another Microsoft account than this session’s.'),
    ).toBeTruthy();
    channel.postMessage({ type: 'reauth', ok: true });
    channel.close();
    await expect(done).resolves.toEqual({ ok: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the page Microsoft comes back to tells the page that asked, and closes', async () => {
    const heard: unknown[] = [];
    const channel = new BroadcastChannel(REAUTH_CHANNEL);
    channel.onmessage = (e) => heard.push(e.data);
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    window.history.replaceState(null, '', '/reauth-done?reauth_error=reauth_not_fresh');
    render(<ReauthDonePage />);
    await waitFor(() =>
      expect(heard).toEqual([{ type: 'reauth', ok: false, error: 'reauth_not_fresh' }]),
    );
    expect(close).toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('did not go through');
    channel.close();
    close.mockRestore();
    window.history.replaceState(null, '', '/');
  });
});
