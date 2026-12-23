import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { must } from '@wansurvey/schema';
import { ErrorText } from './ui.js';

const CATEGORIES = ['callbacks', 'assignments', 'returned', 'exports'] as const;
type Category = (typeof CATEGORIES)[number];

const supported = () =>
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  typeof window !== 'undefined' &&
  'PushManager' in window &&
  'Notification' in window;

const keyBytes = (b64u: string) => {
  const pad = '='.repeat((4 - (b64u.length % 4)) % 4);
  const raw = atob((b64u + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const b64u = (buf: ArrayBuffer | null) =>
  buf
    ? btoa(String.fromCharCode(...new Uint8Array(buf)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    : '';

/** What this browser has chosen, and how to change it (shared by the account menu and the bubbles). */
export function usePushCategories() {
  const { i18n } = useTranslation();
  const config = useQuery({
    queryKey: ['push-config'],
    queryFn: () => api<{ enabled: boolean; publicKey: string | null }>('/push/config'),
    enabled: supported(),
    staleTime: 3_600_000,
  });
  const [chosen, setChosen] = useState<Category[]>([]);
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNote();
  // The server's own reason when it gave one; the browser's words are in English.
  const failed = (e: unknown) =>
    setError(e instanceof ApiError ? { error: e } : { key: 'app.notifications.failed' });

  const load = useCallback(async () => {
    if (!supported()) return;
    setDenied(Notification.permission === 'denied');
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return setChosen([]);
    const s = await api<{ subscribed: boolean; categories: Category[] }>(
      `/push/subscription?endpoint=${encodeURIComponent(sub.endpoint)}`,
    );
    setChosen(s.subscribed ? s.categories : []);
  }, []);
  useEffect(() => {
    if (config.data?.enabled) void load().catch(() => undefined);
  }, [config.data?.enabled, load]);

  const save = async (next: Category[]) => {
    setBusy(true);
    setError(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!next.length) {
        if (sub) {
          await api('/push/subscription', { method: 'DELETE', body: { endpoint: sub.endpoint } });
          await sub.unsubscribe();
        }
        return setChosen([]);
      }
      if (!sub) {
        if ((await Notification.requestPermission()) !== 'granted') return setDenied(true);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(must(config.data?.publicKey, "the server's push key")),
        });
      }
      await api('/push/subscription', {
        method: 'PUT',
        body: {
          endpoint: sub.endpoint,
          keys: { p256dh: b64u(sub.getKey('p256dh')), auth: b64u(sub.getKey('auth')) },
          categories: next,
          lang: i18n.resolvedLanguage ?? 'es',
        },
      });
      setChosen(next);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setError(null);
    await api('/push/test', { method: 'POST' }).catch(failed);
  };

  const available = supported() && !!config.data?.enabled;
  return { available, chosen, denied, busy, error, save, test };
}

/**
 * Web notifications for this browser (ADR 0001, decision 6), chosen by category in the account
 * menu: nothing is asked of the browser until the person ticks one. Hidden where the browser
 * cannot do it or the server has no keys.
 */
export function Notifications() {
  const { t } = useTranslation();
  const { available, chosen, denied, busy, error, save, test } = usePushCategories();
  if (!available) return null;

  return (
    <fieldset className="flex flex-col gap-1.5" data-testid="notifications" disabled={busy}>
      <legend className="eyebrow mb-1">{t('app.notifications.title')}</legend>
      {denied ? <p className="text-xs text-slate-600">{t('app.notifications.denied')}</p> : null}
      {CATEGORIES.map((c) => (
        <label key={c} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={chosen.includes(c)}
            onChange={(e) =>
              void save(e.target.checked ? [...chosen, c] : chosen.filter((x) => x !== c))
            }
          />
          {t(`app.notifications.categories.${c}`)}
        </label>
      ))}
      {chosen.length ? (
        <button
          type="button"
          className="touch-link self-start text-xs text-indigo-ink-700 underline"
          onClick={() => void test()}
        >
          {t('app.notifications.test')}
        </button>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </fieldset>
  );
}

/**
 * A small bubble where callbacks are listed: switches on the browser notice for callbacks about
 * to be due (and off again) without opening the account menu. Hidden where notices cannot work.
 */
export function CallbackReminders() {
  const { t } = useTranslation();
  const { available, chosen, denied, busy, error, save } = usePushCategories();
  if (!available) return null;
  const on = chosen.includes('callbacks');
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-indigo-100 bg-indigo-50 p-3 text-sm"
      data-testid="callback-reminders"
    >
      <p>{on ? t('cati.reminders.on') : t('cati.reminders.off')}</p>
      {denied ? <p className="text-xs text-slate-700">{t('app.notifications.denied')}</p> : null}
      <button
        type="button"
        disabled={busy || denied}
        className="self-start rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-on-fill hover:bg-indigo-500 disabled:bg-slate-200 disabled:text-slate-600"
        onClick={() =>
          void save(on ? chosen.filter((c) => c !== 'callbacks') : [...chosen, 'callbacks'])
        }
      >
        {on ? t('cati.reminders.turnOff') : t('cati.reminders.turnOn')}
      </button>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
