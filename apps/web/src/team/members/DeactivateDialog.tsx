import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../../ui/Dialog.js';
import { dateTime } from '../../format.js';
import { Button } from '../../routes/ui.js';
import type { Member } from './model.js';
/**
 * Deactivating someone: what it does, and the open cases they leave behind (per project, with
 * those on a device), so they can be reassigned first.
 */
export function DeactivateDialog({
  member,
  pending,
  onCancel,
  onConfirm,
}: {
  member: Member;
  pending: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={t('team.deactivateDialog.title', { name: member.name })}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="button" disabled={pending} onClick={onConfirm}>
            {t('team.deactivateDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-slate-700">{t('team.deactivateDialog.body')}</p>
        {member.workload.length ? (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-ink-800">
            <ul className="flex flex-col gap-2" data-testid="deactivate-cases">
              {member.workload.map((w) => (
                <li key={w.projectId}>
                  <span className="font-medium">
                    {t('team.deactivateDialog.cases', {
                      count: w.open,
                      project: w.projectName,
                    })}
                  </span>
                  {' · '}
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId: w.projectId }}
                    search={{ tab: 'cases' }}
                    className="font-medium text-indigo-ink-700 underline"
                  >
                    {t('team.deactivateDialog.openCases', { project: w.projectName })}
                  </Link>
                  {w.onDevice ? (
                    <p className="mt-0.5">
                      {t('team.deactivateDialog.onDevice', {
                        count: w.onDevice,
                        date: w.deviceSince ? dateTime(w.deviceSince) : '…',
                      })}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="mt-2">{t('team.deactivateDialog.reassign')}</p>
          </div>
        ) : (
          <p className="text-slate-600">{t('team.deactivateDialog.noCases')}</p>
        )}
      </div>
    </Dialog>
  );
}
