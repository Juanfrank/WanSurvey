import { useTranslation } from 'react-i18next';
import type { Member } from './model.js';
/** How many open cases the person has, and how many of them are on a device. */
export function OpenCases({ member }: { member: Member }) {
  const { t } = useTranslation();
  const open = member.workload.reduce((n, w) => n + w.open, 0);
  const onDevice = member.workload.reduce((n, w) => n + w.onDevice, 0);
  return (
    <>
      <div>{open}</div>
      {onDevice ? (
        <div className="whitespace-nowrap text-xs text-amber-ink-800">
          {t('team.onDevice', { count: onDevice })}
        </div>
      ) : null}
    </>
  );
}
