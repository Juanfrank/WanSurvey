import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { checkDevice, wipeDevice } from '../interview/device.js';
import { DEVICE_REVOKED_EVENT } from '../interview/sync.js';
import { Button } from '../routes/ui.js';
import { setOfflineDays } from './offline-session.js';

/**
 * Whether this device was marked lost or revoked (security audit M10): asked of the server at
 * the app's start and when the connection comes back, and said by any sync the server refuses
 * with DEVICE_REVOKED. Also notes the server's limit on offline use.
 */
export function useDeviceGuard(userId: string | null): boolean {
  const [revoked, setRevoked] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let live = true as boolean; // false once the page is left, while the wipe runs
    const check = async () => {
      if (navigator.onLine === false) return;
      const status = await checkDevice().catch(() => null);
      if (!live || !status) return;
      setOfflineDays(status.offlineDays);
      if (status.revoked) setRevoked(true);
    };
    const refused = () => setRevoked(true);
    const back = () => void check();
    void check();
    window.addEventListener('online', back);
    window.addEventListener(DEVICE_REVOKED_EVENT, refused);
    return () => {
      live = false;
      window.removeEventListener('online', back);
      window.removeEventListener(DEVICE_REVOKED_EVENT, refused);
    };
  }, [userId]);
  return revoked;
}

/**
 * Says that the device was marked lost while its offline data is deleted (all of it, unsent
 * work included: lost by design), then ends the session, so the device is left with nothing of
 * the person's. Shown in place of the whole app.
 */
export function DeviceRevoked({ userId, onDone }: { userId: string; onDone(): void }) {
  const { t } = useTranslation();
  const [wiped, setWiped] = useState(false);
  useEffect(() => {
    let live = true as boolean; // false once the page is left, while the wipe runs
    void (async () => {
      await wipeDevice(userId);
      // The session ends at once: closing the page now leaves nothing usable behind.
      await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
      if (live) setWiped(true);
    })();
    return () => {
      live = false;
    };
  }, [userId]);
  return (
    <main className="mx-auto flex max-w-lg flex-col gap-4 p-8" data-testid="device-revoked">
      <h1 className="text-xl font-semibold">{t('device.revoked.title')}</h1>
      <p>{t('device.revoked.body')}</p>
      <p role="status" className="text-slate-700">
        {wiped ? t('device.revoked.wiped') : t('device.revoked.wiping')}
      </p>
      <p className="text-sm text-slate-600">{t('device.revoked.help')}</p>
      <div>
        <Button type="button" disabled={!wiped} onClick={onDone}>
          {t('device.revoked.signIn')}
        </Button>
      </div>
    </main>
  );
}

/** The copy of the person kept for offline use is too old: a sign-in with a connection. */
export function OfflineTooLongPage({ days, onRetry }: { days: number; onRetry(): void }) {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex max-w-lg flex-col gap-4 p-8" data-testid="offline-too-long">
      <h1 className="text-xl font-semibold">{t('device.offlineTooLong.title')}</h1>
      <p>{t('device.offlineTooLong.body', { count: days })}</p>
      <div>
        <Button type="button" onClick={onRetry}>
          {t('device.offlineTooLong.retry')}
        </Button>
      </div>
    </main>
  );
}
