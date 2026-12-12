import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../routes/ui.js';
import { router } from '../router.js';
import { applyUpdate, onUpdateChange, updateWaiting } from '../sw-update.js';

/** An interview screen: the update waits until the person leaves it. */
export const INTERVIEW_PATH = /^\/projects\/[^/]+\/interviews\/[^/]+\/?$/;

const onNavigate = (l: () => void) => router.subscribe('onResolved', l);
const pathname = () => router.state.location.pathname;

/**
 * "A new version is ready": shown once a new version of the app has installed and waits
 * (`sw-update.ts`), so the person chooses when the page reloads with it. Not on an interview
 * screen, where it waits until the interview is left; "Later" hides it until the next version.
 */
export function UpdateBanner() {
  const { t } = useTranslation();
  const ready = useSyncExternalStore(onUpdateChange, updateWaiting);
  const path = useSyncExternalStore(onNavigate, pathname);
  const [later, setLater] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!ready || later || INTERVIEW_PATH.test(path)) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center justify-center gap-3 border-t border-slate-300 bg-white px-4 py-3 shadow-lg print:hidden"
    >
      <p className="text-navy">{t('ui.update.ready')}</p>
      <div className="flex gap-2">
        <Button
          size="sm"
          busy={busy}
          onClick={() => {
            setBusy(true);
            applyUpdate();
          }}
        >
          {t('ui.update.apply')}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setLater(true)}>
          {t('ui.update.later')}
        </Button>
      </div>
    </div>
  );
}
