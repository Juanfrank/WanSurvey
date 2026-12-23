import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { BasisGuide, BasisMeaning } from './LawfulBasis.js';
import { LAWFUL_BASES, type CawiSettings, type LawfulBasis } from '@wansurvey/schema';
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { clipboard } from '../browser.js';
import type { Project } from '../types/project.js';
import { Dialog } from '../ui/Dialog.js';
import { controlCls, FoldedHelp, inputCls, smallBtn } from '../ui/fields.js';
import { localiseError, useNote, type Note } from '../i18n-messages.js';
import { LinkBuilder } from './LinkBuilder.js';
import { toCsv } from '../csv.js';
import { InfoTip } from '../cases/samplingControls.js';
import { maskLink } from './linkParams.js';
import { Button, Drawer, ErrorText, type MenuEntry } from '../routes/ui.js';
import { DataTable, type DataColumn } from '../routes/DataTable.js';
import { queryKeys, useProject, useSaveMutation } from '../queries.js';
import { usesMode } from '../modes.js';
import { useConfirm } from '../ui/confirm.js';
import { useMe } from '../routes/AppLayout.js';
import { emptyFieldsIn, fillTemplate } from './templateText.js';

interface TemplateRow {
  kind: 'invitation' | 'reminder';
  language: string;
  subject: string;
  body: string;
  custom: boolean;
}

interface Funnel {
  total: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  started: number;
  completed: number;
  bounced: number;
  reminders: number;
}

interface Wave {
  id: string;
  name: string;
  status: 'draft' | 'sending' | 'sent';
  questionnaireId: string;
  reminderDays: number[];
  filter: string | null;
  createdAt: string;
  funnel: Funnel;
  channel: 'email' | 'sms' | 'links';
  linksExpireAt: string | null;
}

/** A day chosen in a date field, as the end of that day where the person is. */
const endOfDay = (day: string) => new Date(`${day}T23:59:59.999`).toISOString();
/** An instant as the local day a date field shows. */
const localDay = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const STEPS = [
  'sent',
  'delivered',
  'opened',
  'clicked',
  'started',
  'completed',
  'bounced',
] as const;

type Step = (typeof STEPS)[number] | 'made';

/**
 * The steps of a wave's funnel that its channel can record. A links-only wave sends nothing: its
 * links are made, then started and completed. An SMS has no delivery report, open pixel nor
 * bounce: it is sent, its link clicked, the survey started and completed.
 */
export function stepsOf(channel: Wave['channel']): readonly Step[] {
  if (channel === 'links') return ['made', 'started', 'completed'];
  if (channel === 'sms') return ['sent', 'clicked', 'started', 'completed'];
  return STEPS;
}

/**
 * A wave that would reach nobody is refused and stays a draft: why, in the words of this tab
 * (no case matches its rule, or none of those it matches can be reached).
 */
export function sendErrorNote(error: unknown): Note {
  if (!(error instanceof ApiError) || error.code !== 'NO_RECIPIENTS') return { error };
  return noRecipientsNote(Number(error.body.matched ?? 0));
}

/** Why a wave reaches nobody, from how many cases its rule matches (all left out). */
const noRecipientsNote = (matched: number): Note =>
  matched > 0
    ? { key: 'cawi.waves.noRecipientsReached', vars: { count: matched } }
    : { key: 'cawi.waves.noRecipients' };

/** How many cases a preview left out, whatever the channel's reasons. */
const leftOut = (skipped: Record<string, number>) =>
  Object.values(skipped).reduce((a, b) => a + b, 0);

/** Placeholders shown literally in help text (not filled by the interface's translations). */
const LITERAL = {
  case: { field: '{{case.field}}', campo: '{{case.campo}}' },
  link: '{{link}}',
  unsubscribe: '{{unsubscribe}}',
  project: '{{project.name}}',
  org: '{{org.name}}',
};

/**
 * Web surveys for project staff: the lawful basis and completion page, e-mail wording with a
 * preview, waves with their funnel, the open link and the do-not-e-mail list.
 */
/** How a web wave reaches people (its words: `cawi.links.channels`). */
export const WAVE_CHANNELS = ['email', 'sms', 'links'] as const;

export function CawiTab({
  projectId,
  questionnaireId,
}: {
  projectId: string;
  questionnaireId: string;
}) {
  return (
    <div className="flex flex-col gap-8 text-sm">
      <WavesSection projectId={projectId} questionnaireId={questionnaireId} />
      <OpenLinkSection projectId={projectId} questionnaireId={questionnaireId} />
    </div>
  );
}

/** The project's web survey settings: sending, e-mail wording and the do-not-e-mail list. */
export function CawiProjectSettings({ project }: { project: Project }) {
  return (
    <div className="flex flex-col gap-8 text-sm">
      <SendingSettings project={project} />
      <TemplatesSection project={project} />
      <Suppressions projectId={project.id} />
    </div>
  );
}

function SendingSettings({ project }: { project: Project }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<CawiSettings>(project.settings.cawi);
  const [message, setMessage] = useNote();
  useEffect(() => setForm(project.settings.cawi), [project.settings.cawi]);
  const save = useSaveMutation({
    mutationFn: () =>
      api<Project>(`/projects/${project.id}`, {
        method: 'PATCH',
        body: { settings: { cawi: form } },
      }),
    onSuccess: (p) => {
      qc.setQueryData(queryKeys.project(project.id), p);
      setMessage({ key: 'cawi.settings.saved' });
    },
    setNote: setMessage,
  });
  return (
    <form
      className="flex flex-col gap-3"
      aria-labelledby="cawi-settings"
      onSubmit={(e) => {
        e.preventDefault();
        setMessage(null);
        save.mutate();
      }}
    >
      <h2 id="cawi-settings" className="text-base font-semibold">
        {t('cawi.settings.title')}
      </h2>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cawi.settings.lawfulBasis')}</span>
        <select
          className={`${controlCls} w-auto`}
          aria-describedby="cawi-lawful-help cawi-lawful-meaning"
          value={form.lawfulBasis ?? ''}
          onChange={(e) =>
            setForm({ ...form, lawfulBasis: (e.target.value || null) as LawfulBasis | null })
          }
        >
          <option value="">{t('cawi.settings.none')}</option>
          {LAWFUL_BASES.map((b) => (
            <option key={b} value={b}>
              {t(`cawi.settings.bases.${b}`)}
            </option>
          ))}
        </select>
      </label>
      <BasisMeaning basis={form.lawfulBasis} id="cawi-lawful-meaning" />
      <FoldedHelp id="cawi-lawful-help" className="-mt-2 max-w-prose">
        {t('cawi.settings.lawfulHelp')}
      </FoldedHelp>
      <BasisGuide />
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.trackOpens}
          onChange={(e) => setForm({ ...form, trackOpens: e.target.checked })}
        />
        <span>{t('cawi.settings.trackOpens')}</span>
      </label>
      <FoldedHelp className="-mt-2 max-w-prose">{t('cawi.settings.trackOpensHelp')}</FoldedHelp>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cawi.settings.senderName')}</span>
        <input
          className={inputCls}
          aria-describedby="cawi-sender-help"
          value={form.senderName}
          maxLength={100}
          onChange={(e) => setForm({ ...form, senderName: e.target.value })}
        />
      </label>
      <FoldedHelp id="cawi-sender-help" className="-mt-2 max-w-prose">
        {t('cawi.settings.senderHelp')}
      </FoldedHelp>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cawi.settings.completionMessage')}</span>
        <textarea
          className={`${inputCls} min-h-[3rem]`}
          aria-describedby="cawi-completion-help"
          value={form.completionMessage}
          maxLength={2000}
          onChange={(e) => setForm({ ...form, completionMessage: e.target.value })}
        />
      </label>
      <FoldedHelp id="cawi-completion-help" className="-mt-2 max-w-prose">
        {t('cawi.settings.completionHelp')}
      </FoldedHelp>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cawi.settings.redirectUrl')}</span>
        <input
          type="url"
          className={inputCls}
          value={form.redirectUrl}
          placeholder="https://"
          onChange={(e) => setForm({ ...form, redirectUrl: e.target.value })}
        />
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          {t('common.save')}
        </Button>
        <p role="status" aria-live="polite">
          {message}
        </p>
      </div>
    </form>
  );
}

function TemplatesSection({ project }: { project: Project }) {
  const projectId = project.id;
  const { t } = useTranslation();
  const me = useMe();
  const senders = {
    project: project.name,
    org: me.data?.tenants.find((x) => x.id === me.data.tenantId)?.name ?? '',
  };
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['email-templates', projectId],
    queryFn: () => api<TemplateRow[]>(`/projects/${projectId}/email-templates`),
  });
  const sample = useQuery({
    queryKey: ['cases-preview', projectId],
    queryFn: () =>
      api<{ rows: { externalId: string; sample: Record<string, unknown> }[] }>(
        `/projects/${projectId}/cases?limit=1`,
      ),
  });
  const [kind, setKind] = useState<'invitation' | 'reminder'>('invitation');
  const languages = [...new Set((list.data ?? []).map((x) => x.language))];
  const [language, setLanguage] = useState('es');
  const current = list.data?.find((x) => x.kind === kind && x.language === language);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [message, setMessage] = useNote();
  const currentKey = current && `${current.kind}/${current.language}`;
  const currentSubject = current?.subject;
  const currentBody = current?.body;
  useEffect(() => {
    if (currentSubject !== undefined && currentBody !== undefined) {
      setSubject(currentSubject);
      setBody(currentBody);
    }
  }, [currentKey, currentSubject, currentBody]);
  const save = useSaveMutation({
    mutationFn: () =>
      api<TemplateRow[]>(`/projects/${projectId}/email-templates`, {
        method: 'PUT',
        body: { kind, language, subject, body },
      }),
    onSuccess: (rows) => {
      qc.setQueryData(['email-templates', projectId], rows);
      setMessage({ key: 'cawi.templates.saved' });
    },
    setNote: setMessage,
  });
  const example = sample.data?.rows[0];
  const shown = example?.sample ?? {};
  // A field the wording uses that the example case has no value for: its e-mail would read
  // "Estimado(a) :". Said beside the preview, with the way to give it a fallback.
  const missing = example ? emptyFieldsIn(`${subject}\n${body}`, shown) : [];

  return (
    <section aria-labelledby="cawi-templates" className="flex flex-col gap-3">
      <h2 id="cawi-templates" className="text-base font-semibold">
        {t('cawi.templates.title')}
      </h2>
      <FoldedHelp className="max-w-prose">
        {t('cawi.templates.help', {
          ...LITERAL,
          fallback: `{{case.first_name|${t('cawi.templates.fallbackWord')}}}`,
        })}
      </FoldedHelp>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('cawi.templates.kind')}</span>
          <select
            className={`${controlCls} w-auto`}
            value={kind}
            onChange={(e) => setKind(e.target.value as 'invitation' | 'reminder')}
          >
            {(['invitation', 'reminder'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`cawi.templates.kinds.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {languages.length > 1 ? (
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t('cawi.templates.language')}</span>
            <select
              className={`${controlCls} w-auto`}
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
            >
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {current && !current.custom ? (
          <span className="self-end text-slate-600">{t('cawi.templates.default')}</span>
        ) : null}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setMessage(null);
            save.mutate();
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t('cawi.templates.subject')}</span>
            <input
              className={inputCls}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t('cawi.templates.body')}</span>
            <textarea
              className={`${inputCls} min-h-[14rem] font-mono text-xs`}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={save.isPending || !subject.trim() || !body.trim()}>
              {t('cawi.templates.save')}
            </Button>
            <p role="status" aria-live="polite">
              {message}
            </p>
          </div>
        </form>
        <section
          aria-label={t('cawi.templates.preview')}
          className="rounded-md border border-slate-200 bg-white p-3"
          data-testid="template-preview"
        >
          <p className="mb-2 text-xs text-slate-600">
            {t('cawi.templates.preview')}
            {example ? ` · ${t('cawi.templates.previewCase')} ${example.externalId}` : ''}
          </p>
          <p className="font-semibold">{fillTemplate(subject, shown, senders)}</p>
          <p className="mt-2 whitespace-pre-line">{fillTemplate(body, shown, senders)}</p>
          {missing.length ? (
            <p
              className="mt-3 rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2 text-xs"
              data-testid="template-empty-fields"
            >
              {t('cawi.templates.emptyFields', {
                count: missing.length,
                fields: missing.join(', '),
                example: `{{case.${missing[0]}|${t('cawi.templates.fallbackWord')}}}`,
                interpolation: { escapeValue: false },
              })}
            </p>
          ) : null}
        </section>
      </div>
    </section>
  );
}

function WavesSection({
  projectId,
  questionnaireId,
}: {
  projectId: string;
  questionnaireId: string;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const all = useQuery({
    queryKey: ['waves', projectId],
    queryFn: () => api<Wave[]>(`/projects/${projectId}/waves`),
    refetchInterval: 10_000,
  });
  // The outreach (waves) of this questionnaire.
  const waves = { data: all.data?.filter((w) => w.questionnaireId === questionnaireId) };
  const qs = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () =>
      api<{ id: string; name: string; publishedVersions: number }[]>(
        `/projects/${projectId}/questionnaires`,
      ),
  });
  const published = !!qs.data?.find((q) => q.id === questionnaireId)?.publishedVersions;
  const [name, setName] = useState('');
  const [filter, setFilter] = useState('');
  const [reminders, setReminders] = useState('3, 7');
  const [toCati, setToCati] = useState(false);
  // Handing bounced e-mails to the telephone team only where the project calls.
  const calls = usesMode(useProject(projectId).data?.modesEnabled, 'CATI');
  const [expires, setExpires] = useState('');
  const [channel, setChannel] = useState<'email' | 'sms' | 'links'>('email');
  const [linksOf, setLinksOf] = useState<string | null>(null);
  const [message, setMessage] = useNote();
  // "New outreach" opens its form in a side panel; it closes once the outreach is made.
  const [creating, setCreating] = useState(false);
  const formId = useId();
  const create = useSaveMutation({
    mutationFn: () =>
      api<Wave>(`/projects/${projectId}/waves`, {
        method: 'POST',
        idempotent: true,
        body: {
          name: name.trim(),
          questionnaireId,
          ...(filter.trim() ? { filter: filter.trim() } : {}),
          reminderDays: (channel === 'links' ? '' : reminders)
            .split(/[,\s]+/)
            .filter(Boolean)
            .map(Number)
            .filter((n) => Number.isInteger(n) && n > 0),
          bouncesToCati: calls && toCati,
          channel,
          ...(expires ? { linksExpireAt: endOfDay(expires) } : {}),
        },
      }),
    onSuccess: async () => {
      setMessage({ key: 'cawi.waves.created' });
      setName('');
      setExpires('');
      setCreating(false);
    },
    invalidate: [['waves', projectId]],
    // Shown in the side panel, which stays open.
  });
  const send = useSaveMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm?: boolean }) =>
      api<{
        queued: number;
        links?: number;
        skipped: {
          noEmail?: number;
          noPhone?: number;
          badNumber?: number;
          optedOut: number;
          suppressed: number;
        };
      }>(`/projects/${projectId}/waves/${id}/send`, {
        method: 'POST',
        body: { confirm: !!confirm },
      }),
    onSuccess: async (r, { id }) => {
      if (r.links !== undefined) {
        setMessage({ key: 'cawi.links.made', vars: { count: r.links } });
        setLinksOf(id);
      } else
        setMessage({
          parts: [
            { key: 'cawi.waves.queued', vars: { count: r.queued } },
            {
              key: 'cawi.waves.skipped',
              vars: {
                noEmail:
                  (r.skipped.noEmail ?? 0) + (r.skipped.noPhone ?? 0) + (r.skipped.badNumber ?? 0),
                optedOut: r.skipped.optedOut,
                suppressed: r.skipped.suppressed,
              },
            },
          ],
        });
    },
    invalidate: [['waves', projectId]],
    setNote: ({ error }) => setMessage(sendErrorNote(error)),
  });

  /** An SMS wave costs money: what it would do and cost is shown first, and a large one asks twice. */
  const sendSms = async (w: Wave) => {
    try {
      const p = await api<{
        recipients: number;
        skipped: Record<string, number>;
        estimatedSegments: number;
        estimatedCost: number;
        needsConfirmation: boolean;
        confirmAbove: number;
      }>(`/projects/${projectId}/waves/${w.id}/preview`);
      // Nobody to write to: nothing to confirm, the wave stays a draft.
      if (!p.recipients) return setMessage(noRecipientsNote(leftOut(p.skipped)));
      if (!(await confirm({ message: t('cawi.sms.confirm', { name: w.name, ...p }) }))) return;
      if (p.needsConfirmation && !(await confirm({ message: t('cawi.sms.confirmBig', p) }))) return;
      send.mutate({ id: w.id, confirm: p.needsConfirmation });
    } catch (e) {
      setMessage(sendErrorNote(e));
    }
  };

  /**
   * An e-mail wave cannot be called back once sent: whom it reaches, whom it leaves out and why,
   * and the reminders that follow are said first, from the same plan the send uses.
   */
  const sendEmail = async (w: Wave) => {
    try {
      const p = await api<{
        recipients: number;
        skipped: { noEmail: number; optedOut: number; suppressed: number };
        reminders: number;
        emptyFields?: { field: string; cases: number }[];
      }>(`/projects/${projectId}/waves/${w.id}/preview`);
      const left = p.skipped.noEmail + p.skipped.optedOut + p.skipped.suppressed;
      // Nobody to write to: nothing to confirm, the wave stays a draft.
      if (!p.recipients) return setMessage(noRecipientsNote(left));
      const message = [
        t('cawi.waves.confirm', { name: w.name, count: p.recipients }),
        left ? t('cawi.waves.confirmSkipped', { count: left, ...p.skipped }) : '',
        p.reminders ? t('cawi.waves.confirmReminders', { count: p.reminders }) : '',
        // A sample field the wording uses that some recipients have no value for.
        ...(p.emptyFields ?? []).map((f) =>
          t('cawi.waves.confirmEmptyField', { count: f.cases, field: f.field }),
        ),
        t('cawi.waves.confirmFinal'),
      ]
        .filter(Boolean)
        .join('\n\n');
      const ok = await confirm({
        title: t('cawi.waves.confirmTitle', { name: w.name }),
        message,
        confirmLabel: t('cawi.waves.sendConfirm'),
      });
      if (ok) send.mutate({ id: w.id });
    } catch (e) {
      setMessage({ error: e });
    }
  };

  return (
    <section aria-labelledby="cawi-waves" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="cawi-waves" className="text-base font-semibold">
          {t('cawi.waves.title')}
        </h2>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          aria-haspopup="dialog"
          onClick={() => {
            create.reset();
            setCreating(true);
          }}
        >
          + {t('cawi.waves.new')}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="empty:hidden" data-testid="waves-message">
        {message}
      </p>
      {waves.data?.length ? (
        <ul className="flex flex-col gap-3" data-testid="waves">
          {waves.data.map((w) => (
            <li
              key={w.id}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              data-wave={w.name}
            >
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <span className="font-semibold">{w.name}</span>
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs">
                  {t(`cawi.waves.status.${w.status}`)}
                </span>
                {w.filter ? <code className="text-xs text-slate-600">{w.filter}</code> : null}
                {w.status === 'draft' ? (
                  <Button
                    type="button"
                    className="ml-auto px-3 py-1 text-sm"
                    disabled={send.isPending}
                    aria-label={
                      w.channel === 'links'
                        ? t('cawi.links.make', { name: w.name })
                        : t('cawi.waves.send', { name: w.name })
                    }
                    onClick={() =>
                      w.channel === 'sms'
                        ? void sendSms(w)
                        : w.channel === 'links'
                          ? send.mutate({ id: w.id })
                          : void sendEmail(w)
                    }
                  >
                    {w.channel === 'links'
                      ? t('cawi.links.makeShort')
                      : t('cawi.waves.sendConfirm')}
                  </Button>
                ) : (
                  // Every wave sent has its personal links, e-mailed and texted ones too: one
                  // forwarded, or a person who asks for more time, is handled here.
                  <button
                    type="button"
                    className="ml-auto rounded-md border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50"
                    aria-expanded={linksOf === w.id}
                    onClick={() => setLinksOf(linksOf === w.id ? null : w.id)}
                  >
                    {t('cawi.links.show')}
                  </button>
                )}
                {w.channel === 'links' ? (
                  <span className="rounded bg-indigo-50 px-2 py-0.5 text-xs text-indigo-ink-800">
                    {t('cawi.links.chip')}
                  </span>
                ) : null}
                {w.linksExpireAt ? (
                  <span className="text-xs text-slate-600" data-testid="wave-expiry">
                    {t('cawi.links.expireOn', { day: localDay(w.linksExpireAt) })}
                  </span>
                ) : null}
              </div>
              {linksOf === w.id ? <WaveLinks projectId={projectId} wave={w} /> : null}
              <FunnelChart name={w.name} funnel={w.funnel} channel={w.channel} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-slate-600">{t('cawi.waves.none')}</p>
      )}
      {creating ? (
        <Drawer
          title={t('cawi.waves.new')}
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                form={formId}
                disabled={create.isPending || !name.trim() || !published}
              >
                {t('cawi.waves.create')}
              </Button>
            </>
          }
        >
          <form
            id={formId}
            className="flex flex-col gap-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              setMessage(null);
              create.mutate();
            }}
          >
            <p role="alert" className="text-red-ink-700 empty:hidden">
              {create.isError ? localiseError(t, create.error) : ''}
            </p>
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t('common.name')}</span>
                <input
                  className={controlCls}
                  value={name}
                  required
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t('cawi.waves.filter')}</span>
                <input
                  className={`${controlCls} font-mono`}
                  value={filter}
                  placeholder={t('cawi.waves.filterHelp')}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </label>
              <label className={`flex flex-col gap-1 ${channel === 'links' ? 'hidden' : ''}`}>
                <span className="font-medium">{t('cawi.waves.reminders')}</span>
                <input
                  className={controlCls}
                  value={reminders}
                  aria-describedby="cawi-reminders-help"
                  onChange={(e) => setReminders(e.target.value)}
                />
                <span id="cawi-reminders-help" className="text-xs text-slate-600">
                  {t('cawi.waves.remindersHelp')}
                </span>
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium">{t('cawi.links.expires')}</span>
                <input
                  type="date"
                  className={controlCls}
                  value={expires}
                  min={localDay(new Date().toISOString())}
                  aria-describedby="cawi-expires-help"
                  onChange={(e) => setExpires(e.target.value)}
                />
                <span id="cawi-expires-help" className="text-xs text-slate-600">
                  {t('cawi.links.expiresHelp')}
                </span>
              </label>
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 font-medium">{t('cawi.links.channel')}</legend>
              {WAVE_CHANNELS.map((c) => (
                <label key={c} className="flex items-start gap-2">
                  <input
                    type="radio"
                    className="mt-1"
                    name="wave-channel"
                    checked={channel === c}
                    onChange={() => setChannel(c)}
                  />
                  <span>
                    <span className="font-medium">{t(`cawi.links.channels.${c}`)}</span>
                    {c === 'email' ? null : (
                      <InfoTip
                        id={`wave-channel-${c}`}
                        term={t(`cawi.links.channels.${c}`)}
                        text={t(`cawi.links.channelTips.${c}`)}
                        // The panel's edges clip the bubble: the SMS (i) sits nearer the left.
                        align={c === 'sms' ? 'start' : 'center'}
                      />
                    )}
                    <span className="block text-xs text-slate-600">
                      {t(`cawi.links.channelHints.${c}`)}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {calls && (channel === 'email' || channel === 'sms') ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={toCati}
                  onChange={(e) => setToCati(e.target.checked)}
                />
                {t('cawi.waves.bouncesToCati')}
              </label>
            ) : null}
          </form>
        </Drawer>
      ) : null}
    </section>
  );
}

type WaveLink = {
  id: string;
  externalId: string;
  url: string;
  status: string;
  expiresAt: string | null;
  revokedAt: string | null;
};

/** How many personal links are listed at first, and added by "Show 20 more". */
const LINKS_STEP = 20;
/**
 * Links are read from the server a page at a time (each listing logged): this many for the
 * screen, and the most the server gives per request for the file.
 */
const LINKS_PAGE = 500;
const LINKS_FILE_PAGE = 1000;

/** The address of a page of a wave's links: `limit` of them after the link given. */
function linksPage(
  projectId: string,
  waveId: string,
  after: WaveLink | null,
  limit: number,
  download = false,
) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (download) q.set('for', 'download');
  if (after) {
    q.set('afterExternalId', after.externalId);
    q.set('afterId', after.id);
  }
  return `/projects/${projectId}/waves/${waveId}/links?${q.toString()}`;
}

/**
 * The personal links of a wave: one per case, to hand out by any channel ("links only"), or those
 * an e-mail or SMS wave sent, to see, revoke or give more time. Link
 * parameters can be added to all of them (e.g. ?sede=2 for a branch), behind "Link parameters".
 * Each link opens a person's survey, so they are handled like passwords: cut short on screen,
 * shown or copied one by one, and every listing and download is logged. The list shows 20 at a
 * time; each row's actions (show, copy, change the expiry date, revoke) are in its "⋯".
 */
function WaveLinks({ projectId, wave }: { projectId: string; wave: Wave }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [extra, setExtra] = useState('');
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useNote();
  const [limit, setLimit] = useState(LINKS_STEP);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [dating, setDating] = useState<WaveLink | null>(null);
  const paramsId = useId();
  // Kept as a message key, so it follows a change of interface language.
  const [note, setNote] = useState<{ key: string; values: Record<string, string> } | null>(null);
  const qc = useQueryClient();
  // Each change is logged by the server; the list is read again afterwards (and that listing too).
  const changed = (key: string, values: Record<string, string>) => {
    setProblem(null);
    setNote({ key, values });
    void qc.invalidateQueries({ queryKey: ['wave-links', wave.id] });
  };
  const revoke = useSaveMutation({
    mutationFn: (l: WaveLink) =>
      api(`/projects/${projectId}/waves/${wave.id}/links/${l.id}/revoke`, { method: 'POST' }),
    onSuccess: (_, l) => changed('cawi.links.revoked', { id: l.externalId }),
    setNote: setProblem,
  });
  const expiry = useSaveMutation({
    mutationFn: ({ l, day }: { l: WaveLink; day: string }) =>
      api(`/projects/${projectId}/waves/${wave.id}/links/${l.id}`, {
        method: 'PATCH',
        body: { expiresAt: day ? endOfDay(day) : null },
      }),
    onSuccess: (_, { l, day }) => {
      setDating(null);
      changed(day ? 'cawi.links.expirySet' : 'cawi.links.expiryCleared', {
        id: l.externalId,
        day,
      });
    },
  });
  const links = useInfiniteQuery({
    queryKey: ['wave-links', wave.id],
    queryFn: ({ pageParam }) =>
      api<WaveLink[]>(linksPage(projectId, wave.id, pageParam, LINKS_PAGE)),
    initialPageParam: null as WaveLink | null,
    // A full page may have more behind it: the next starts after its last link.
    getNextPageParam: (last) => (last.length === LINKS_PAGE ? (last.at(-1) ?? null) : null),
    // Each listing is logged: fetched when opened, not again on every focus of the window.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const [built, setBuilt] = useState('');
  // The parameters of the builder, then any typed by hand, go on every link.
  const params = [built, extra.trim().replace(/^[?&]+/, '')].filter(Boolean).join('&');
  const withParams = (url: string) => (params ? `${url}?${params}` : url);
  const csv = async () => {
    setProblem(null);
    // Fetched again for the file, so the log says it was downloaded: page by page, until a
    // page comes back short.
    const all: WaveLink[] = [];
    try {
      for (let after: WaveLink | null = null; ;) {
        const page: WaveLink[] = await api<WaveLink[]>(
          linksPage(projectId, wave.id, after, LINKS_FILE_PAGE, true),
        );
        for (const l of page) all.push(l);
        after = page.at(-1) ?? null;
        if (!after || page.length < LINKS_FILE_PAGE) break;
      }
    } catch (e) {
      setProblem({ error: e });
      return;
    }
    const rows = [
      ['case', 'url', 'status'],
      ...all.map((l) => [l.externalId, withParams(l.url), l.status]),
    ];
    // Formulas neutralised: the external id comes from an imported file (csv.ts).
    const text = toCsv(rows);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = `${wave.name.normalize('NFKD').replace(/[^\w-]+/g, '-') || 'enlaces'}.csv`;
    // Attached for the click, so browsers keep the file name.
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const copy = async (l: WaveLink) => {
    setProblem(null);
    try {
      // Missing on pages not served over HTTPS: say so rather than pretend.
      const board = clipboard();
      if (!board) throw new Error('no clipboard');
      await board.writeText(withParams(l.url));
      setNote({ key: 'cawi.links.copiedOne', values: { id: l.externalId } });
    } catch {
      setNote(null);
      setProblem({ key: 'cawi.links.copyFailed' });
    }
  };
  const closed = (l: WaveLink) => !!l.revokedAt || l.status === 'completed';
  const entriesFor = (l: WaveLink): MenuEntry[] => [
    {
      type: 'item',
      id: 'show',
      label: t(shown.has(l.externalId) ? 'cawi.links.hideOne' : 'cawi.links.showOne', {
        id: l.externalId,
      }),
      onSelect: () =>
        setShown((s) => {
          const next = new Set(s);
          if (!next.delete(l.externalId)) next.add(l.externalId);
          return next;
        }),
    },
    {
      type: 'item',
      id: 'copy',
      label: t('cawi.links.copyOne', { id: l.externalId }),
      onSelect: () => void copy(l),
    },
    {
      type: 'item',
      id: 'expiry',
      label: t('cawi.links.changeExpiry'),
      disabled: closed(l),
      onSelect: () => {
        expiry.reset();
        setDating(l);
      },
    },
    { type: 'separator' },
    {
      type: 'item',
      id: 'revoke',
      label: t('cawi.links.revokeOne', { id: l.externalId }),
      disabled: closed(l) || revoke.isPending,
      onSelect: async () => {
        if (
          await confirm({
            message: t('cawi.links.revokeConfirm', { id: l.externalId }),
            danger: true,
          })
        )
          revoke.mutate(l);
      },
    },
  ];
  const all = links.data?.pages.flat() ?? [];
  const rows = all.slice(0, limit);
  // The wave's own count of links until every page is read; then the links read.
  const total = links.hasNextPage ? Math.max(wave.funnel.total, all.length) : all.length;
  const more = () => {
    setLimit((n) => n + LINKS_STEP);
    // The next page is read once the screen is about to run past what has been read.
    if (limit + LINKS_STEP > all.length && links.hasNextPage && !links.isFetchingNextPage)
      void links.fetchNextPage();
  };
  const linkColumns: DataColumn<WaveLink>[] = [
    {
      id: 'case',
      header: t('cawi.links.case'),
      sticky: 'start',
      className: 'font-mono whitespace-nowrap',
      cell: (l) => l.externalId,
    },
    {
      // Cut short until shown (like a password); a long address wraps instead of widening.
      id: 'url',
      header: t('cawi.links.url'),
      maxWidth: '28rem',
      className: 'font-mono text-xs [overflow-wrap:anywhere]',
      cell: (l) => (
        <span data-link-url="">
          {shown.has(l.externalId) ? withParams(l.url) : maskLink(withParams(l.url))}
        </span>
      ),
    },
    {
      id: 'status',
      header: t('common.status'),
      card: 'status',
      className: 'whitespace-nowrap',
      cell: (l) => t(`cawi.links.statuses.${l.status}`),
    },
    {
      id: 'expires',
      header: t('cawi.links.expiresCol'),
      className: 'whitespace-nowrap tabular-nums',
      cell: (l) => (
        <span data-testid="link-expiry">
          {l.expiresAt ? localDay(l.expiresAt) : t('cawi.links.noExpiry')}
        </span>
      ),
    },
  ];
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-md bg-slate-50 p-3" data-testid="wave-links">
      {wave.channel === 'links' ? null : (
        <p className="text-sm text-slate-700" data-testid="links-sent">
          {t(`cawi.links.sentBy.${wave.channel}`)}
        </p>
      )}
      <p className="flex items-center text-sm font-medium text-amber-ink-900" role="note">
        {t('cawi.links.secretShort')}
        <InfoTip
          id="links-secret"
          term={t('cawi.links.secretShort')}
          text={t('cawi.links.secret')}
          align="start"
        />
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={smallBtn}
          aria-expanded={paramsOpen}
          aria-controls={paramsId}
          onClick={() => setParamsOpen((o) => !o)}
        >
          {t('cawi.links.paramsOpen')}
          {params ? ` · ${params.split('&').filter(Boolean).length}` : ''}{' '}
          <span aria-hidden="true">{paramsOpen ? '▴' : '▾'}</span>
        </button>
        <Button type="button" size="sm" onClick={() => void csv()}>
          {t('cawi.links.download')}
        </Button>
        <span className="text-xs text-slate-600">
          {t('cawi.links.shown', { shown: rows.length, total })}
        </span>
        <p role="alert" className="text-sm text-red-ink-700 empty:hidden">
          {problem}
        </p>
        <p role="status" className="text-sm text-slate-700 empty:hidden" data-testid="links-note">
          {note ? t(note.key, note.values) : ''}
        </p>
      </div>
      {/* Folded, not unmounted: the builder keeps its choices while it is closed. */}
      <div id={paramsId} hidden={!paramsOpen} className="flex flex-col gap-2">
        <FoldedHelp className="text-sm">{t('cawi.links.help')}</FoldedHelp>
        <LinkBuilder
          projectId={projectId}
          questionnaireId={wave.questionnaireId}
          baseUrl={all[0]?.url ?? null}
          onQueryChange={setBuilt}
          segments={false}
        />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t('cawi.links.params')}</span>
          <input
            className={`${controlCls} max-w-md font-mono`}
            value={extra}
            placeholder="sede=2"
            onChange={(e) => setExtra(e.target.value)}
          />
        </label>
      </div>
      <DataTable
        label={t('cawi.links.listOf', { name: wave.name })}
        rows={rows}
        rowKey={(l) => l.externalId}
        rowLabel={(l) => l.externalId}
        columns={linkColumns}
        rowProps={(l) => ({ 'data-link': l.externalId })}
        moreActions={entriesFor}
        moreLabel={(l) => t('cawi.links.actionsOne', { id: l.externalId })}
        // On a phone, copying the link is in view on its card (the rest in «⋯»); a revoked or
        // completed link has nothing left to send.
        cardAction={(l) =>
          closed(l) ? null : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label={t('cawi.links.copyOne', { id: l.externalId })}
              onClick={() => void copy(l)}
            >
              {t('common.copy')}
            </Button>
          )
        }
      />
      {all.length > rows.length || links.hasNextPage ? (
        <div>
          <button type="button" className={smallBtn} onClick={more}>
            {t('cawi.links.showMore', { count: Math.max(0, total - rows.length) })}
          </button>
        </div>
      ) : null}
      {dating ? (
        <ExpiryDialog
          link={dating}
          pending={expiry.isPending}
          error={expiry.isError ? localiseError(t, expiry.error) : ''}
          onClose={() => setDating(null)}
          onSave={(day) => expiry.mutate({ l: dating, day })}
        />
      ) : null}
    </div>
  );
}

/** Changes (or clears) the end date of one personal link. */
function ExpiryDialog({
  link,
  pending,
  error,
  onClose,
  onSave,
}: {
  link: WaveLink;
  pending: boolean;
  error: string;
  onClose(): void;
  onSave(day: string): void;
}) {
  const { t } = useTranslation();
  const [day, setDay] = useState(localDay(link.expiresAt));
  const helpId = useId();
  const formId = useId();
  return (
    <Dialog
      title={t('cawi.links.expiryTitle', { id: link.externalId })}
      onClose={onClose}
      closeLabel={t('common.close')}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={pending || day === localDay(link.expiresAt)}
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(day);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('cawi.links.expiresCol')}</span>
          <input
            type="date"
            className={`${controlCls} w-auto self-start`}
            aria-label={t('cawi.links.expiresOne', { id: link.externalId })}
            aria-describedby={helpId}
            value={day}
            onChange={(e) => setDay(e.target.value)}
          />
          <span id={helpId} className="text-xs text-slate-600">
            {t('cawi.links.expiryEmpty')}
          </span>
        </label>
        <p role="alert" className="text-red-ink-700 empty:hidden">
          {error}
        </p>
      </form>
    </Dialog>
  );
}

/** Horizontal bars, each step as a share of the invitations, with the numbers as text. */
function FunnelChart({
  name,
  funnel,
  channel,
}: {
  name: string;
  funnel: Funnel;
  channel: Wave['channel'];
}) {
  const { t } = useTranslation();
  const total = Math.max(1, funnel.total);
  return (
    <figure aria-label={t('cawi.waves.funnel', { name })} data-testid="funnel">
      <dl className="grid grid-cols-[minmax(0,11rem)_minmax(3rem,1fr)_6rem] items-center gap-x-3 gap-y-1">
        {stepsOf(channel).map((s) => {
          const n = s === 'made' ? funnel.total : funnel[s];
          return (
            <div key={s} className="contents" data-step={s} data-count={n}>
              <dt>{t(`cawi.waves.steps.${s}`)}</dt>
              <dd className="h-3 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                <div
                  className={`h-full ${s === 'bounced' ? 'bg-red-500' : s === 'completed' ? 'bg-emerald-600' : 'bg-indigo-500'}`}
                  style={{ width: `${(n / total) * 100}%` }}
                />
              </dd>
              <dd className="text-right tabular-nums">
                {t('cawi.waves.ofTotal', { n, total: funnel.total })}
              </dd>
            </div>
          );
        })}
      </dl>
      {/* A links-only wave sends no reminders. */}
      {channel === 'links' ? null : (
        <figcaption className="mt-2 text-xs text-slate-600">
          {t('cawi.waves.reminderCount', { count: funnel.reminders })}
        </figcaption>
      )}
    </figure>
  );
}

function OpenLinkSection({
  projectId,
  questionnaireId,
}: {
  projectId: string;
  questionnaireId: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const link = useQuery({
    queryKey: ['open-link', projectId],
    queryFn: () =>
      api<{ link: { active: boolean; url: string } | null }>(`/projects/${projectId}/open-link`),
  });
  const qs = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () =>
      api<{ id: string; name: string; publishedVersions: number }[]>(
        `/projects/${projectId}/questionnaires`,
      ),
  });
  const first = useMemo(
    () => qs.data?.find((q) => q.id === questionnaireId && q.publishedVersions > 0)?.id,
    [qs.data, questionnaireId],
  );
  const [error, setError] = useNote();
  const toggle = useSaveMutation({
    onMutate: () => setError(null),
    mutationFn: (active: boolean) =>
      api<{ link: { active: boolean; url: string } }>(`/projects/${projectId}/open-link`, {
        method: 'PUT',
        body: { active, ...(link.data?.link ? {} : { questionnaireId: first }) },
      }),
    onSuccess: (r) => qc.setQueryData(['open-link', projectId], r),
    setNote: setError,
  });
  const l = link.data?.link;
  // The link builder (answers and segments in the link) waits behind a button.
  const [builderOpen, setBuilderOpen] = useState(false);
  const builderId = useId();
  return (
    <section aria-labelledby="cawi-open" className="flex flex-col gap-2">
      <h2 id="cawi-open" className="text-base font-semibold">
        {t('cawi.openLink.title')}
      </h2>
      <p className="text-slate-600">{t('cawi.openLink.help')}</p>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={!!l?.active}
          disabled={toggle.isPending || (!l && !first)}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
        {t('cawi.openLink.active')}
      </label>
      <ErrorText>{error}</ErrorText>
      {l?.active ? (
        <>
          <p>
            <span className="font-medium">{t('cawi.openLink.url')}:</span>{' '}
            <a
              className="break-all text-indigo-ink-700 underline"
              href={l.url}
              data-testid="open-link"
            >
              {l.url}
            </a>
          </p>
          <div>
            <button
              type="button"
              className={smallBtn}
              aria-expanded={builderOpen}
              aria-controls={builderId}
              onClick={() => setBuilderOpen((o) => !o)}
            >
              {t('cawi.links.paramsOpen')} <span aria-hidden="true">{builderOpen ? '▴' : '▾'}</span>
            </button>
          </div>
          <div id={builderId} hidden={!builderOpen}>
            <LinkBuilder
              projectId={projectId}
              questionnaireId={questionnaireId}
              baseUrl={l.url}
              shortLink
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

function Suppressions({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ['suppressions', projectId],
    queryFn: () =>
      api<{ id: string; email: string; reason: string; createdAt: string }[]>(
        `/projects/${projectId}/suppressions`,
      ),
  });
  return (
    <details className="rounded-md border border-slate-200 bg-white p-3">
      <summary className="cursor-pointer font-semibold">
        {t('cawi.suppressions.title', { count: list.data?.length ?? 0 })}
      </summary>
      <ul className="mt-2 grid gap-1 sm:grid-cols-2">
        {(list.data ?? []).map((s) => (
          <li key={s.id}>
            {s.email}{' '}
            <span className="text-slate-600">
              ({t(`cawi.suppressions.reasons.${s.reason}`, { defaultValue: s.reason })})
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
