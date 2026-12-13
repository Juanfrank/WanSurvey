import {
  needsVisitTime,
  takesVisitTime,
  VISIT_OUTCOMES,
  visitClosesCase,
  type VisitOutcome,
} from '@wansurvey/schema';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dateTime } from '../format.js';
import { useNote } from '../i18n-messages.js';
import type { VisitInput } from '../interview/visits.js';
import type { DeviceCase } from '../interview/store.js';
import { Badge, Button } from '../routes/ui.js';
import { Dialog } from '../ui/Dialog.js';
import { controlCls, FoldedHelp } from '../ui/fields.js';

/** `datetime-local` wants the device's local time, to the minute. */
const localInput = (d: Date) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/**
 * A visit that ended without an interview (1.3): what happened at the door, from a short list
 * in plain words (each gives the case an AAPOR disposition), the agreed time for an appointment
 * and a note. Saved on the device with or without a connection; the case's earlier visits are
 * listed under it, so the interviewer knows how many there were before knocking again.
 */
export function VisitDialog({
  c,
  onClose,
  onSave,
}: {
  c: DeviceCase;
  onClose(): void;
  /** Saves the visit; a rejection is shown in the dialog. */
  onSave(input: VisitInput): Promise<void>;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [outcome, setOutcome] = useState<VisitOutcome | null>(null);
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useNote();
  const max = c.capi.maxVisits;
  const visits = [...(c.visits ?? [])].reverse();
  const withTime = !!outcome && takesVisitTime(outcome);

  const save = async () => {
    if (!outcome) return;
    setProblem(null);
    const at = when ? new Date(when) : null;
    if (needsVisitTime(outcome) && !at) {
      setProblem({ key: 'device.visit.timeRequired' });
      return;
    }
    if (withTime && at && at.getTime() < Date.now() - 60_000) {
      setProblem({ key: 'device.visit.timePast' });
      return;
    }
    setBusy(true);
    try {
      await onSave({
        outcome,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(withTime && at ? { appointmentAt: at.toISOString() } : {}),
      });
    } catch (e) {
      setProblem({ error: e });
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('device.visit.title', { id: c.externalId })}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!outcome || busy}>
            {t('device.visit.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4 text-sm"
        data-testid="visit-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p>{t('device.visit.intro')}</p>
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="mb-1 font-medium">{t('device.visit.what')}</legend>
          {VISIT_OUTCOMES.map((o) => (
            <label
              key={o}
              className="flex min-h-11 items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5"
            >
              <input
                type="radio"
                name="visit-outcome"
                value={o}
                checked={outcome === o}
                onChange={() => setOutcome(o)}
              />
              <span className="flex-1">{t(`device.visit.outcomes.${o}`)}</span>
              {visitClosesCase(o) ? <Badge tone="warning">{t('device.visit.closes')}</Badge> : null}
            </label>
          ))}
        </fieldset>
        <FoldedHelp>
          {max ? t('device.visit.closesHelp', { max }) : t('device.visit.closesHelpNoMax')}
        </FoldedHelp>
        {withTime ? (
          <label className="flex flex-col gap-1">
            <span className="font-medium">
              {needsVisitTime(outcome) ? t('device.visit.when') : t('device.visit.whenOptional')}
            </span>
            <input
              type="datetime-local"
              className={`${controlCls} w-auto max-w-full`}
              value={when}
              min={localInput(new Date())}
              required={needsVisitTime(outcome)}
              onChange={(e) => setWhen(e.target.value)}
            />
          </label>
        ) : null}
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('device.visit.note')}</span>
          <textarea
            className={`${controlCls} min-h-[3rem]`}
            maxLength={2000}
            value={note}
            aria-describedby={`${formId}-note-help`}
            onChange={(e) => setNote(e.target.value)}
          />
          <span id={`${formId}-note-help`} className="text-xs text-slate-600">
            {t('device.visit.noteHelp')}
          </span>
        </label>
        <p role="alert" className="empty:hidden font-medium text-red-ink-800">
          {problem}
        </p>
        <section aria-labelledby={`${formId}-earlier`} className="flex flex-col gap-1">
          <h3 id={`${formId}-earlier`} className="font-medium">
            {t('device.visit.earlier')}
          </h3>
          {visits.length ? (
            <ol className="flex flex-col gap-0.5" data-testid="visit-history">
              {visits.map((v) => (
                <li key={v.id}>
                  <time className="text-slate-600">{dateTime(v.at)}</time> ·{' '}
                  {t(`device.visit.outcomes.${v.outcome}`, { defaultValue: v.outcome })}
                  {v.appointmentAt
                    ? ` · ${t('device.visit.appointmentAt', { date: dateTime(v.appointmentAt) })}`
                    : ''}
                  {v.sent ? '' : ` · ${t('device.visit.unsent')}`}
                  {v.note ? <span className="block text-slate-700">{v.note}</span> : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-slate-600">{t('device.visit.none')}</p>
          )}
        </section>
      </form>
    </Dialog>
  );
}
