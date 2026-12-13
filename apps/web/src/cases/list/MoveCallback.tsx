import { utcToZoned, zonedToUtc } from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { useNote } from '../../i18n-messages.js';
import { useSaveMutation } from '../../queries.js';
import { Button } from '../../routes/ui.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { isFieldWorker, useAssignees } from '../hooks.js';

/**
 * A supervisor moves a waiting callback to another time (in the respondent's time zone, in which
 * it was booked) or gives it to someone else; the case goes with it.
 */
export function MoveCallback({
  projectId,
  caseId,
  at,
  tz,
  userId,
  onDone,
}: {
  projectId: string;
  caseId: string;
  at: string;
  tz: string;
  userId: string | null;
  onDone(): Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const initial = utcToZoned(new Date(at), tz);
  const [when, setWhen] = useState(initial);
  const [who, setWho] = useState(userId ?? '');
  const [note, setNote] = useNote();
  const people = useAssignees(projectId, open);
  const save = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/cati/callbacks/${caseId}`, {
        method: 'PATCH',
        body: {
          // The time only when changed: an overdue callback can still be given to someone else.
          ...(when !== initial ? { at: zonedToUtc(when, tz).toISOString() } : {}),
          userId: who || null,
        },
      }),
    setNote,
    onSuccess: async () => {
      setOpen(false);
      setNote({ key: 'cases.detail.callbackMoved' });
      await onDone();
    },
  });
  if (!open)
    return (
      <span className="flex flex-wrap items-center gap-2">
        <button type="button" className={smallBtn} onClick={() => setOpen(true)}>
          {t('cases.detail.moveCallback')}
        </button>
        <span role="status" aria-live="polite">
          {note}
        </span>
      </span>
    );
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-md border border-indigo-200 bg-indigo-50/50 p-3"
      data-testid="move-callback"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cases.detail.callbackWhen', { tz })}</span>
        <input
          type="datetime-local"
          className={`${controlCls} w-auto`}
          value={when}
          required
          onChange={(e) => setWhen(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cases.detail.callbackWho')}</span>
        <select
          className={`${controlCls} w-auto`}
          value={who}
          onChange={(e) => setWho(e.target.value)}
        >
          <option value="">{t('cases.detail.callbackAnyone')}</option>
          {(people.data ?? []).filter(isFieldWorker).map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.name}
            </option>
          ))}
          {/* Kept while the list loads, or when the person no longer works cases here. */}
          {userId && !people.data?.some((p) => p.userId === userId && isFieldWorker(p)) ? (
            <option value={userId}>{t('cases.detail.callbackCurrent')}</option>
          ) : null}
        </select>
      </label>
      <Button type="submit" size="sm" busy={save.isPending}>
        {t('common.save')}
      </Button>
      <button
        type="button"
        className={smallBtn}
        onClick={() => {
          setOpen(false);
          setNote(null);
        }}
      >
        {t('common.cancel')}
      </button>
      <p role="status" aria-live="polite" className="w-full empty:hidden">
        {note}
      </p>
    </form>
  );
}
