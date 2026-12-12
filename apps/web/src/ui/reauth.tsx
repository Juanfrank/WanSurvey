import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, setReauthHandler, type ApiErrorBody, type Me } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { Button, ErrorText, Field } from '../routes/ui.js';
import { Dialog } from './Dialog.js';

/**
 * Signing in again before a sensitive action (the API's 403 `REAUTH_REQUIRED`: the sign-in
 * settings, API keys, webhooks, roles, exports with personal data). `api` hands the refusal here
 * and sends the action again once the person has signed in; nothing else on the page changes.
 *
 * - A session of a password: the password (and the code, for an account that has one), in this
 *   dialog.
 * - A Microsoft session: Microsoft, in a window of its own (`/api/v1/auth/sso/reauth`), which
 *   comes back to `/reauth-done`; that page tells this one through a `BroadcastChannel` and
 *   closes. A browser that blocks the window goes to Microsoft in this tab instead (the action
 *   is not sent again then: the person does it once more on their return).
 */
export const REAUTH_CHANNEL = 'wansurvey-reauth';

/** What `/reauth-done` says to the page that asked: done, or why not. */
export interface ReauthMessage {
  type: 'reauth';
  ok: boolean;
  error?: string;
}

/** Where Microsoft's sign-in again starts, and where it comes back to. */
export const ssoReauthUrl = (returnTo: string) =>
  `/api/v1/auth/sso/reauth?${new URLSearchParams({ returnTo }).toString()}`;

interface Pending {
  id: number;
  method: 'password' | 'microsoft';
  resolve(done: boolean): void;
}

// One request at a time (two actions refused together share it); kept outside React so that
// `api` can ask from anywhere, as `confirm.tsx` does.
let current: Pending | null = null;
const waiting: ((done: boolean) => void)[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const publish = (next: Pending | null) => {
  current = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

function ask(body: ApiErrorBody): Promise<boolean> {
  return new Promise((resolve) => {
    if (current) {
      waiting.push(resolve);
      return;
    }
    publish({
      id: nextId++,
      method: body.method === 'microsoft' ? 'microsoft' : 'password',
      resolve,
    });
  });
}

function finish(done: boolean) {
  const was = current;
  publish(null);
  was?.resolve(done);
  for (const w of waiting.splice(0)) w(done);
}

/** Shows the sign-in again `api` asks for. Mount it once, inside the application. */
export function ReauthHost() {
  useEffect(() => setReauthHandler(ask), []);
  const request = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
  if (!request) return null;
  return request.method === 'microsoft' ? (
    <MicrosoftReauth key={request.id} />
  ) : (
    <PasswordReauth key={request.id} />
  );
}

function PasswordReauth() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // The code only for an account that has one (as at sign-in).
  const withCode = !!qc.getQueryData<Me>(['me'])?.user.totpEnabled;
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNote();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/reauth', {
        method: 'POST',
        body: { password, ...(withCode ? { code: code.trim() } : {}) },
      });
      finish(true);
    } catch (err) {
      setError({ error: err });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={t('account.reauth.title')}
      onClose={() => finish(false)}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => finish(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="reauth-form" busy={busy}>
            {t('account.reauth.submit')}
          </Button>
        </>
      }
    >
      <form id="reauth-form" className="flex flex-col gap-4" onSubmit={submit}>
        <p className="text-sm text-slate-700">{t('account.reauth.intro')}</p>
        <ErrorText>{error}</ErrorText>
        <Field
          id="reauth-password"
          type="password"
          label={t('account.reauth.password')}
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          autoFocus
        />
        {withCode ? (
          <Field
            id="reauth-code"
            label={t('account.reauth.code')}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
        ) : null}
      </form>
    </Dialog>
  );
}

function MicrosoftReauth() {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The window's page says how it went.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(REAUTH_CHANNEL);
    // Any page of the app may post on the channel: only a well-formed answer counts.
    channel.onmessage = (e: MessageEvent<Partial<ReauthMessage> | null>) => {
      if (e.data?.type !== 'reauth') return;
      if (e.data.ok) finish(true);
      else {
        setOpened(false);
        setError(e.data.error ?? 'generic');
      }
    };
    return () => channel.close();
  }, []);
  const start = () => {
    setError(null);
    const popup = window.open(
      ssoReauthUrl('/reauth-done'),
      'wansurvey-reauth',
      'popup,width=520,height=680',
    );
    if (popup) setOpened(true);
    // Windows blocked: Microsoft in this tab, back to this page.
    else window.location.assign(ssoReauthUrl(location.pathname + location.search));
  };
  return (
    <Dialog
      title={t('account.reauth.title')}
      onClose={() => finish(false)}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => finish(false)}>
            {t('common.cancel')}
          </Button>
          <Button type="button" onClick={start} busy={opened}>
            {t('account.reauth.microsoft')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-slate-700">
        <p>{t('account.reauth.microsoftIntro')}</p>
        {opened ? <p role="status">{t('account.reauth.waiting')}</p> : null}
        <ErrorText>
          {error
            ? t(`account.reauth.errors.${error}`, {
                defaultValue: t('account.reauth.errors.generic'),
              })
            : null}
        </ErrorText>
      </div>
    </Dialog>
  );
}

/**
 * Where Microsoft's sign-in again comes back to, in its own window: tells the page that asked
 * (`?reauth_error=<code>` when it failed) and closes.
 */
export function ReauthDonePage() {
  const { t } = useTranslation();
  const error = new URLSearchParams(location.search).get('reauth_error');
  useEffect(() => {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(REAUTH_CHANNEL);
      channel.postMessage({
        type: 'reauth',
        ok: !error,
        ...(error ? { error } : {}),
      } satisfies ReauthMessage);
      channel.close();
    }
    window.close();
  }, [error]);
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center text-slate-700">
      <p role="status">{error ? t('account.reauth.failed') : t('account.reauth.done')}</p>
    </main>
  );
}
