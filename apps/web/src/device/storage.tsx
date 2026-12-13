import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fileSize } from '../format.js';
import { keepStorage, storageProtection, type StorageProtection } from '../interview/store.js';
import { smallBtn } from '../ui/fields.js';
import type { ConfirmOptions } from '../ui/confirm.js';

/** How safe the offline data is on this device, read on arrival and again on request. */
export function useStorageProtection() {
  const [protection, setProtection] = useState<StorageProtection | null>(null);
  const refresh = useCallback(async () => {
    const p = await storageProtection();
    setProtection(p);
    return p;
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { protection, refresh };
}

/**
 * Before cases are downloaded: asks the browser to keep the data (Firefox asks the person;
 * Chrome and Edge decide alone, and agree for an installed app), and when it still does not
 * promise to, asks the person whether to download all the same. A browser may delete data it
 * did not promise to keep, under storage pressure or (Safari) after seven days without a
 * visit, and interviews not yet sent would go with it.
 */
export async function readyToDownload(
  confirm: (options: ConfirmOptions) => Promise<boolean>,
  t: (key: string) => string,
): Promise<boolean> {
  if (await keepStorage()) return true;
  return confirm({
    title: t('device.storage.confirmTitle'),
    message: `${t('device.storage.unprotected')} ${t('device.storage.whatToDo')}`,
    confirmLabel: t('device.storage.downloadAnyway'),
  });
}

/**
 * Says whether the browser protects the offline data on this device, with what to do when it
 * does not, and how much room the site uses when the browser tells.
 */
export function StorageNotice({
  protection,
  onProtect,
}: {
  protection: StorageProtection | null;
  onProtect(): void;
}) {
  const { t } = useTranslation();
  if (!protection) return null;
  const usage =
    protection.usage !== undefined && protection.quota
      ? t('device.storage.usage', {
          used: fileSize(protection.usage),
          quota: fileSize(protection.quota),
        })
      : null;
  if (protection.persisted)
    return (
      <p className="text-xs text-slate-700" data-testid="storage" data-persisted="true">
        {t('device.storage.protected')}
        {usage ? ` ${usage}` : null}
      </p>
    );
  return (
    <section
      aria-labelledby="device-storage"
      data-testid="storage"
      data-persisted="false"
      className="flex flex-col gap-1 rounded-md border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
    >
      <h2 id="device-storage" className="font-semibold">
        {t('device.storage.title')}
      </h2>
      <p>
        {t('device.storage.unprotected')} {t('device.storage.whatToDo')}
      </p>
      {usage ? <p className="text-xs">{usage}</p> : null}
      <div>
        <button type="button" className={smallBtn} onClick={onProtect}>
          {t('device.storage.allow')}
        </button>
      </div>
    </section>
  );
}
