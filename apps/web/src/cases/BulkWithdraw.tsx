import { useId, useState } from 'react';
import { dangerBtn } from './Misidentified.js';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Dialog } from '../ui/Dialog.js';
import { controlCls, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import { type Note, useNote } from '../i18n-messages.js';
import { Button } from '../routes/ui.js';
import { useSaveMutation } from '../queries.js';
import { dateTime } from '../format.js';

/**
 * Withdraws one case from its drawer, as the bulk withdrawal does: asked first, with an optional
 * reason that goes in the case's history. A case on an interviewer's device is said to be: what
 * is done on it there is no longer taken once it is withdrawn. It can be reinstated later.
 */
export function WithdrawCase({
  projectId,
  caseId,
  externalId,
  onDevice,
  onDone,
}: {
  projectId: string;
  caseId: string;
  externalId: string;
  /** When the case was downloaded to a device and not given back (null: it is not). */
  onDevice: string | null;
  onDone(): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useNote();
  const formId = useId();
  const send = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/cases/${caseId}`, {
        method: 'PATCH',
        body: { status: 'withdrawn', ...(reason.trim() ? { reason: reason.trim() } : {}) },
      }),
    onSuccess: async () => {
      setOpen(false);
      setReason('');
      setError(null);
      onDone();
    },
    invalidate: [
      ['case', caseId],
      ['cases', projectId],
    ],
    setNote: setError,
  });
  return (
    <>
      <button type="button" className={dangerBtn} onClick={() => setOpen(true)}>
        {t('cases.detail.withdraw')}
      </button>
      {open ? (
        <Dialog
          title={t('cases.withdraw.oneTitle', { id: externalId })}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                {t('common.cancel')}
              </Button>
              <button
                type="submit"
                form={formId}
                className="rounded-md border border-red-700 bg-red-700 px-4 py-2 text-sm font-semibold text-on-fill hover:border-red-800 hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={send.isPending}
              >
                {t('cases.withdraw.confirm')}
              </button>
            </>
          }
        >
          <form
            id={formId}
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              send.mutate();
            }}
          >
            <p>{t('cases.withdraw.oneHelp')}</p>
            {onDevice ? (
              <p
                className="rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2"
                data-testid="withdraw-on-device"
              >
                {t('cases.withdraw.onDevice', { time: dateTime(onDevice) })}
              </p>
            ) : null}
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t('cases.withdraw.reasonOptional')}</span>
              <textarea
                className={`${controlCls} min-h-[4rem]`}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {error ? <p role="alert">{error}</p> : null}
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

/**
 * Withdraws the selected cases at once, with one reason for all of them, which goes in each
 * case's history. Cases someone is working on (on a device, in a call, finished) are skipped.
 */
export function BulkWithdraw({
  projectId,
  ids,
  onDone,
}: {
  projectId: string;
  ids: string[];
  onDone(message: Note): void;
}) {
  const { t } = useTranslation();
  const can = useCan('cases.edit', projectId);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useNote();
  const formId = useId();
  const send = useSaveMutation({
    mutationFn: () =>
      api<{ withdrawn: number; skipped: number }>(`/projects/${projectId}/cases/withdraw`, {
        method: 'POST',
        body: { caseIds: ids, reason: reason.trim() },
      }),
    onSuccess: async (r) => {
      setOpen(false);
      setReason('');
      setError(null);
      onDone({ key: 'cases.withdraw.done', vars: { count: r.withdrawn, skipped: r.skipped } });
    },
    invalidate: [['cases', projectId]],
    setNote: setError,
  });
  if (!can) return null;
  return (
    <>
      <button
        type="button"
        className={`${smallBtn} h-8 whitespace-nowrap`}
        disabled={!ids.length}
        onClick={() => setOpen(true)}
      >
        {t('cases.withdraw.open')}
      </button>
      {open ? (
        <Dialog
          title={t('cases.withdraw.title', { count: ids.length })}
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                {t('common.close')}
              </Button>
              <Button
                type="submit"
                form={formId}
                disabled={reason.trim().length < 3 || send.isPending}
              >
                {t('cases.withdraw.confirm')}
              </Button>
            </>
          }
        >
          <form
            id={formId}
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              send.mutate();
            }}
          >
            <p>{t('cases.withdraw.help')}</p>
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t('cases.withdraw.reason')}</span>
              <textarea
                className={`${controlCls} min-h-[4rem]`}
                value={reason}
                maxLength={500}
                required
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {error ? <p role="alert">{error}</p> : null}
          </form>
        </Dialog>
      ) : null}
    </>
  );
}
