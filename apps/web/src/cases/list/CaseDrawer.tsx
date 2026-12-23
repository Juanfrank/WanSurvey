import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { useNote } from '../../i18n-messages.js';
import { Dialog } from '../../ui/Dialog.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { useCan } from '../../ui/useCan.js';
import { Button } from '../../routes/ui.js';
import { Misidentified } from '../Misidentified.js';
import { WithdrawCase } from '../BulkWithdraw.js';
import { PersonalData } from '../PersonalData.js';
import { CallHistory, InterviewHistory, StartInterview, VisitHistory } from '../CaseInterviews.js';
import { useMe } from '../../routes/AppLayout.js';
import type { SampleField } from '../../designer/vars.js';
import { InfoTip } from '../samplingControls.js';
import { dateTime } from '../../format.js';
import { useConfirm } from '../../ui/confirm.js';
import { assignedAge } from './helpers.js';
import { CallState, FieldName, SampleValue, StatusBadge } from './cells.js';
import { MoveCallback } from './MoveCallback.js';
import { SampleEdit } from './SampleEdit.js';
import { SamplingFacts } from './SamplingFacts.js';
import type { CaseDetail } from './types.js';
import { useSaveMutation } from '../../queries.js';

export function CaseDrawer({
  projectId,
  caseId,
  fields,
  onClose,
}: {
  projectId: string;
  caseId: string;
  fields: SampleField[];
  onClose(): void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const canEdit = useCan('cases.edit', projectId);
  const canConduct = useCan('interviews.conduct', projectId);
  const me = useMe();
  const [reveal, setReveal] = useState(false);
  const [editing, setEditing] = useState(false);
  const detail = useQuery({
    queryKey: ['case', caseId, reveal],
    queryFn: () =>
      api<CaseDetail>(`/projects/${projectId}/cases/${caseId}${reveal ? '?reveal=pii' : ''}`),
    gcTime: 0,
  });
  const [priority, setPriority] = useState('');
  const first = useRef<HTMLButtonElement>(null);
  const c = detail.data;
  const casePriority = c?.priority;
  useEffect(() => {
    if (casePriority !== undefined) setPriority(String(casePriority));
  }, [casePriority]);
  const [note, setNote] = useNote();
  // Worded when shown, so it follows the language.
  const [reopened, setReopened] = useState<number | null>(null);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['case', caseId] });
    await qc.invalidateQueries({ queryKey: ['cases', projectId] });
  };
  const hand = useSaveMutation({
    mutationFn: (action: 'claim' | 'release' | 'force-release') =>
      api(`/projects/${projectId}/cases/${caseId}/${action}`, { method: 'POST' }),
    onSuccess: async (_r, action) => {
      setNote({
        key:
          action === 'claim'
            ? 'cases.detail.claimed'
            : action === 'release'
              ? 'cases.detail.released'
              : 'cases.detail.deviceReleased',
      });
      await refresh();
    },
    onError: async (e) => {
      setNote({ error: e });
      await refresh();
    },
  });
  // A case closed after its last call attempt gets a new round (supervisors of phone work).
  const reopen = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/cases/${caseId}/reopen-attempts`, { method: 'POST' }),
    onSuccess: async () => {
      setNote(null);
      setReopened(c?.maxAttempts ?? 0);
      await refresh();
    },
    onError: (e) => {
      setReopened(null);
      setNote({ error: e });
    },
  });
  const patch = useSaveMutation({
    mutationFn: (body: object) =>
      api(`/projects/${projectId}/cases/${caseId}`, { method: 'PATCH', body }),
    onMutate: () => setNote(null),
    setNote,
    invalidate: [
      ['case', caseId],
      ['cases', projectId],
    ],
  });

  const calls = c ? (c.attempts ?? 0) - (c.visits?.length ?? 0) : 0;
  const header = c ? (
    <div className="flex flex-col gap-2 text-sm" data-testid="case-header">
      <div className="flex flex-wrap items-center gap-2">
        {/* Each item ends with its own "·" (the next one follows it), so a wrapped line never
            starts with a separator. */}
        {[
          <StatusBadge key="status" status={c.status} />,
          c.disposition ? (
            <span key="disposition" data-testid="case-disposition">
              {t(`analysis.dispositionLabels.${c.disposition}`, {
                defaultValue: c.disposition,
              })}
            </span>
          ) : null,
          // Its phone calls against the calls allowed: the visits without an interview also
          // count among its attempts, but they have their own limit, shown with them below.
          calls > 0 ? (
            <span key="attempts" data-testid="case-attempts">
              {c.maxAttempts
                ? t('cases.detail.attemptsOf', { count: calls, max: c.maxAttempts })
                : t('cases.detail.attempts', { count: calls })}
            </span>
          ) : null,
          c.assignedName ? (
            <span key="assigned">
              {c.assignedName}
              {c.assignedAt
                ? ` · ${t('cases.list.assignedOn', { date: dateTime(c.assignedAt), age: assignedAge(t, c.assignedAt) })}`
                : ''}
            </span>
          ) : null,
          c.dueAt && ['fresh', 'assigned', 'in_progress'].includes(c.status) ? (
            <span key="due" data-testid="case-due">
              {t('cases.list.dueOn', { date: dateTime(c.dueAt) })}
            </span>
          ) : null,
        ]
          .filter(Boolean)
          .map((item, i, all) => (
            <span key={i} className="inline-flex items-center gap-2">
              {item}
              {i < all.length - 1 ? <span aria-hidden="true">·</span> : null}
            </span>
          ))}
        {c.pii.masked ? (
          <span className="ml-auto flex items-center gap-2">
            <span className="text-slate-600">{t('cases.detail.masked')}</span>
            {c.pii.canReveal ? (
              <button
                ref={first}
                type="button"
                className={smallBtn}
                title={t('cases.detail.revealNote')}
                onClick={() => setReveal(true)}
              >
                {t('cases.detail.reveal')}
              </button>
            ) : null}
          </span>
        ) : c.pii.auto || reveal ? (
          // One line; why they show and the rules for them sit behind the (i).
          <span
            className="ml-auto inline-flex items-center text-slate-600"
            data-testid="pii-confidential"
          >
            {t('cases.detail.confidentialShort')}
            <InfoTip
              id="pii-confidential"
              term={t('cases.detail.confidentialShort')}
              text={t(c.pii.auto ? 'cases.detail.autoShown' : 'cases.detail.confidential')}
              align="end"
            />
          </span>
        ) : null}
      </div>
      {c.nextContactAt && ['fresh', 'assigned', 'in_progress'].includes(c.status) ? (
        <div className="flex flex-wrap items-center gap-2 text-slate-700">
          <CallState c={c} attempts={false} className="" />
          {c.canMoveCallback ? (
            <MoveCallback
              // A fresh form for each callback it shows.
              key={`${c.nextContactAt}-${c.callbackUserId ?? ''}`}
              projectId={projectId}
              caseId={caseId}
              at={c.nextContactAt}
              tz={c.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
              userId={c.callbackUserId ?? null}
              onDone={refresh}
            />
          ) : null}
        </div>
      ) : null}
      {c.checkedOutAt ? (
        <p className="flex flex-wrap items-center gap-2 text-slate-700" data-testid="checked-out">
          {t('cases.detail.onDevice', {
            time: dateTime(c.checkedOutAt),
          })}
          {c.canForceRelease ? (
            <button
              type="button"
              className={smallBtn}
              disabled={hand.isPending}
              onClick={() => hand.mutate('force-release')}
            >
              {t('cases.detail.forceRelease')}
            </button>
          ) : null}
        </p>
      ) : null}
      {c.canClaim || c.canRelease || c.canReopenAttempts || note || reopened !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          {c.canReopenAttempts ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              busy={reopen.isPending}
              onClick={async () => {
                if (
                  await confirm({
                    message: t('cases.detail.reopenAttemptsConfirm', {
                      id: c.externalId,
                      count: c.maxAttempts ?? 0,
                    }),
                  })
                )
                  reopen.mutate();
              }}
            >
              {t('cases.detail.reopenAttempts', { count: c.maxAttempts ?? 0 })}
            </Button>
          ) : null}
          {c.canClaim ? (
            <Button
              type="button"
              size="sm"
              disabled={hand.isPending}
              onClick={() => hand.mutate('claim')}
            >
              {t('cases.detail.claim')}
            </Button>
          ) : null}
          {c.canRelease ? (
            <button
              type="button"
              className={smallBtn}
              disabled={hand.isPending}
              onClick={() => hand.mutate('release')}
            >
              {t('cases.detail.release')}
            </button>
          ) : null}
          <p role="status" aria-live="polite">
            {note ||
              (reopened !== null ? t('cases.detail.attemptsReopened', { count: reopened }) : '')}
          </p>
        </div>
      ) : null}
      {canConduct &&
      (c.status === 'assigned' || c.status === 'in_progress' || c.canClaim) &&
      (c.assignedTo === me.data?.user.id || c.canClaim) ? (
        <StartInterview
          projectId={projectId}
          caseId={caseId}
          externalId={c.externalId}
          resume={c.status === 'in_progress'}
        />
      ) : null}
    </div>
  ) : null;

  return (
    <Dialog
      title={t('cases.detail.title', { id: c?.externalId ?? '…' })}
      onClose={onClose}
      wide
      header={header}
      // Kept in view under a long history (R5), as every dialog's actions.
      footer={
        <Button type="button" variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {!c ? (
        <p aria-busy="true">…</p>
      ) : (
        <div
          // The first section is ruled off by the heading's own line already.
          className="flex flex-col gap-4 text-sm [&>section]:border-t [&>section]:border-slate-200 [&>section]:pt-3 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0"
          data-testid="case-detail"
        >
          <section aria-labelledby="cd-sample">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h3 id="cd-sample" className="font-semibold">
                {t('cases.detail.sample')}
              </h3>
              {canEdit && !editing && Object.keys(c.sample).length ? (
                <button
                  type="button"
                  className={`${smallBtn} ml-auto`}
                  onClick={() => setEditing(true)}
                >
                  {t('cases.detail.edit.open')}
                </button>
              ) : null}
            </div>
            {editing ? (
              <SampleEdit
                // Started again once personal data shows: a hidden value ("•••") must never
                // become what is typed over and saved.
                key={reveal ? 'shown' : 'hidden'}
                projectId={projectId}
                caseId={caseId}
                sample={c.sample}
                fields={fields}
                canSeePersonal={reveal || c.pii.auto || c.pii.canReveal || !c.pii.masked}
                erased={!!c.anonymisedAt}
                onReveal={reveal || c.pii.auto ? undefined : () => setReveal(true)}
                onDone={() => {
                  setEditing(false);
                  setNote({ key: 'cases.detail.edit.saved' });
                }}
                onCancel={() => setEditing(false)}
              />
            ) : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                {Object.entries(c.sample).map(([k, v]) => {
                  const f = fields.find((x) => x.name === k);
                  return (
                    <div key={k} className="contents">
                      <dt className="text-slate-600">
                        <FieldName
                          field={f ?? { name: k, label: null, type: 'text', pii: false }}
                        />
                      </dt>
                      <dd>
                        <SampleValue value={v} />
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </section>
          {c.selectionRole ? (
            <SamplingFacts projectId={projectId} caseId={caseId} c={c} onDone={refresh} />
          ) : null}
          <section aria-labelledby="cd-contacts">
            <h3 id="cd-contacts" className="mb-1 font-semibold">
              {t('cases.detail.contacts')}
            </h3>
            {c.contacts.length ? (
              <ul className="flex flex-col gap-0.5" data-testid="contacts">
                {c.contacts.map((x) => (
                  <li key={x.id}>
                    <span className="text-slate-600">{x.label ?? x.type}:</span> {x.value}
                    {x.lat != null && x.lng != null ? (
                      <>
                        {' '}
                        <span
                          className="font-mono text-xs text-slate-600"
                          data-testid="coordinates"
                        >
                          ({x.lat.toFixed(5)}, {x.lng.toFixed(5)})
                        </span>{' '}
                        <a
                          className="text-xs text-indigo-ink-700 underline"
                          href={`https://www.openstreetmap.org/?mlat=${x.lat}&mlon=${x.lng}#map=17/${x.lat}/${x.lng}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {t('cases.detail.openMap')}
                        </a>
                      </>
                    ) : x.geocodeQuality === 'not_found' ? (
                      <span className="text-xs text-slate-600">
                        {' '}
                        · {t('cases.detail.notFound')}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-600">{t('cases.detail.noContacts')}</p>
            )}
          </section>
          {c.elsewhere?.length ? (
            <p
              className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2"
              data-testid="elsewhere"
            >
              {t('cases.detail.elsewhere', {
                list: c.elsewhere
                  .map((p) => t('cases.detail.elsewhereCases', { name: p.name, count: p.cases }))
                  .join(', '),
              })}
            </p>
          ) : null}
          {c.elsewhereHidden ? (
            <p
              className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2"
              data-testid="elsewhere-hidden"
            >
              {t('cases.detail.elsewhereHidden')}
            </p>
          ) : null}
          {canEdit ? (
            <section aria-labelledby="cd-manage" className="flex flex-wrap items-end gap-2">
              <h3 id="cd-manage" className="w-full font-semibold">
                {t('cases.detail.manage')}
              </h3>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t('cases.detail.priority')}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className={`${controlCls} w-20`}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                />
              </label>
              <button
                type="button"
                className={smallBtn}
                disabled={!/^-?\d+$/.test(priority)}
                onClick={() => patch.mutate({ priority: Number(priority) })}
              >
                {t('common.save')}
              </button>
              {c.canReopen ? (
                <button
                  type="button"
                  className={smallBtn}
                  onClick={() => patch.mutate({ status: 'fresh' })}
                >
                  {/* Named after how it closed: only an expired case is "expired". */}
                  {c.closure === 'expired'
                    ? t('cases.detail.reopenExpired')
                    : t('cases.detail.reopen')}
                </button>
              ) : c.status === 'withdrawn' ? (
                <button
                  type="button"
                  className={smallBtn}
                  onClick={() => patch.mutate({ status: 'fresh' })}
                >
                  {t('cases.detail.reinstate')}
                </button>
              ) : c.status === 'fresh' || c.status === 'assigned' ? (
                <WithdrawCase
                  projectId={projectId}
                  caseId={caseId}
                  externalId={c.externalId}
                  onDevice={c.checkedOutAt ?? null}
                  onDone={() => setNote({ key: 'cases.withdraw.doneOne' })}
                />
              ) : null}
              {c.status !== 'withdrawn' && c.disposition !== 'MISIDENTIFIED' ? (
                <Misidentified projectId={projectId} caseId={caseId} />
              ) : null}
            </section>
          ) : null}
          <InterviewHistory projectId={projectId} caseId={caseId} />
          <CallHistory projectId={projectId} caseId={caseId} />
          <VisitHistory visits={c.visits ?? []} max={c.maxVisits} />
          <PersonalData
            projectId={projectId}
            caseId={caseId}
            externalId={c.externalId}
            anonymisedAt={c.anonymisedAt}
          />
          <section aria-labelledby="cd-history">
            <h3 id="cd-history" className="mb-1 font-semibold">
              {t('cases.detail.history')}
            </h3>
            <ol className="flex flex-col gap-0.5">
              {c.history.map((h, i) => (
                <li key={i}>
                  <time className="text-slate-600">{dateTime(h.at)}</time> ·{' '}
                  {t(`cases.detail.event.${h.type}`, { defaultValue: h.type })}
                  {h.type === 'visit' && typeof h.details.outcome === 'string'
                    ? ` · ${t(`device.visit.outcomes.${h.details.outcome}`, { defaultValue: h.details.outcome })}`
                    : ''}
                  {h.actor ? ` · ${h.actor}` : ''}
                  {/* Why it was withdrawn (or its status changed), when someone said so. */}
                  {typeof h.details.reason === 'string' ? ` · «${h.details.reason}»` : ''}
                  {/* A correction of the sample: what each field said before, a personal one
                      only named. */}
                  {h.details.sample && typeof h.details.sample === 'object'
                    ? ` · ${sampleChanges(t, h.details.sample as Record<string, SampleChange>, fields)}`
                    : ''}
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </Dialog>
  );
}

type SampleChange = { from?: unknown; to?: unknown; personal?: boolean };

/** "city: «Lima» → «Cusco»; first name (personal data)", for a correction in the history. */
function sampleChanges(
  t: TFunction,
  changes: Record<string, SampleChange>,
  fields: SampleField[],
): string {
  const shown = (v: unknown) =>
    v === null || v === undefined || v === '' ? '—' : `«${String(v)}»`;
  return Object.entries(changes)
    .map(([k, c]) => {
      const name = fields.find((f) => f.name === k)?.label || k;
      return c.personal
        ? t('cases.detail.edit.personalChanged', { field: name })
        : t('cases.detail.edit.changed', { field: name, from: shown(c.from), to: shown(c.to) });
    })
    .join('; ');
}
