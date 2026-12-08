import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BasisGuide, BasisMeaning } from '../cawi/LawfulBasis.js';
import {
  FUNCTION_KEYS,
  LAWFUL_BASES,
  type AssignmentMode,
  type LawfulBasis,
  type ProjectSettings,
} from '@wansurvey/schema';
import * as Tabs from '@radix-ui/react-tabs';
import { Children, Fragment, isValidElement, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import type { Project } from '../types/project.js';
import { controlCls, FoldedHelp, smallBtn } from '../ui/fields.js';
import { InfoTip } from './samplingControls.js';
import { useNote } from '../i18n-messages.js';
import { Button } from '../routes/ui.js';
import { subTabCls } from '../routes/tabs.js';
import { CaseExpiryEditor } from './CaseExpiryEditor.js';
import { CleaningEditor } from './CleaningEditor.js';
import { ContactRulesEditor } from './ContactRulesEditor.js';
import { useSampleFields } from './hooks.js';
import { ExitReasonsEditor } from './ExitReasonsEditor.js';
import { CawiProjectSettings } from '../cawi/CawiTab.js';
import { BrandingSettings } from './BrandingSettings.js';
import { useCan } from '../ui/useCan.js';
import { GoalsSection } from '../analysis/GoalsSection.js';
import { ProjectStatusSection } from '../analysis/ProjectStatusSection.js';
import { queryKeys } from '../queries.js';

/** Retention periods offered with one click (days). */
const RETENTION_CHOICES = [90, 180, 365] as const;

/**
 * What the period would do at the next nightly run: how many finished or withdrawn cases would
 * lose their personal data. Asked a moment after typing stops, before anything is saved.
 */
function RetentionPreview({ projectId, days }: { projectId: string; days: number }) {
  const { t } = useTranslation();
  const [settled, setSettled] = useState(days);
  useEffect(() => {
    const id = setTimeout(() => setSettled(days), 400);
    return () => clearTimeout(id);
  }, [days]);
  const preview = useQuery({
    queryKey: ['retention-preview', projectId, settled],
    queryFn: () =>
      api<{ due: number; more: boolean }>(
        `/projects/${projectId}/privacy/retention-preview?days=${settled}`,
      ),
  });
  if (!preview.data) return null;
  return (
    <p className="max-w-prose text-slate-700" data-testid="retention-preview" aria-live="polite">
      {preview.data.due === 0
        ? t('cases.privacy.retentionPreviewNone', { count: settled })
        : t(
            preview.data.more
              ? 'cases.privacy.retentionPreviewMore'
              : 'cases.privacy.retentionPreview',
            { count: preview.data.due, days: settled },
          )}
    </p>
  );
}

/** Per-project switches: automatic personal data for interviewers, and the assignment mode. */
export function SettingsTab({
  project,
  topic,
  only,
}: {
  project: Project;
  topic?: string;
  /** Only these topics (the project setup wizard shows the ones of each step). */
  only?: readonly string[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<ProjectSettings>(project.settings);
  const [message, setMessage] = useNote();
  const sampleFields = useSampleFields(project.id);
  // Personal sample fields, which a project may mark as needed to reach the household.
  const personalFields = Array.isArray(sampleFields.data)
    ? sampleFields.data.filter((f) => f.pii)
    : [];
  useEffect(() => setForm(project.settings), [project.settings]);
  const save = useMutation({
    mutationFn: () =>
      api<Project>(`/projects/${project.id}`, {
        method: 'PATCH',
        // The setup wizard's progress is not edited here: a copy loaded before a step was
        // confirmed would undo it (the API merges the keys sent).
        body: { settings: (({ setup: _setup, ...rest }) => rest)(form) },
      }),
    onSuccess: async (p) => {
      qc.setQueryData(queryKeys.project(project.id), p);
      await qc.invalidateQueries({ queryKey: ['cases', project.id] });
      setMessage({ key: 'cases.settings.saved' });
    },
    onError: (e) => setMessage({ error: e }),
  });
  const modes: AssignmentMode[] = ['assigned', 'pool'];
  const canWeb =
    useCan('cawi.waves', project.id) &&
    (!project.modesEnabled.length || project.modesEnabled.includes('CAWI'));
  // Supervisors who set goals but do not configure the project see only the goals.
  const canUpdate = useCan('projects.update', project.id);
  // Topics in groups, listed down the side: the operation, the modes, the brand and privacy.
  const groups: { id: string; subs: string[] }[] = (
    canUpdate
      ? [
          { id: 'operation', subs: ['assignment', 'review', 'cleaning', 'fieldwork', 'status'] },
          { id: 'modes', subs: ['phone', 'field', ...(canWeb ? ['web'] : []), 'paper'] },
          { id: 'brand', subs: ['look', 'privacy', 'shortcuts'] },
        ]
      : [{ id: 'operation', subs: ['fieldwork'] }]
  )
    .map((g) => ({ ...g, subs: only ? g.subs.filter((x) => only.includes(x)) : g.subs }))
    .filter((g) => g.subs.length);
  const subs = groups.flatMap((g) => g.subs);
  // No choice yet: the first topic (permissions may still be loading).
  const [sub, setSub] = useState<string | null>(topic ?? null);
  const current = sub && subs.includes(sub) ? sub : (subs[0] ?? '');
  // Each topic saves the whole settings with the same request.
  const section = (children: ReactNode) => {
    // Two independent columns on wide screens, the first half of the blocks on the left: each
    // block goes on under the one above it (no row gaps beside a taller neighbour), and a block
    // that grows (help unfolded, a row added) never moves to the other column.
    const blocks = Children.toArray(
      isValidElement<{ children?: ReactNode }>(children) && children.type === Fragment
        ? children.props.children
        : children,
    );
    const half = Math.ceil(blocks.length / 2);
    const column = (items: ReactNode[]) =>
      items.length ? <div className="flex min-w-0 flex-col gap-5">{items}</div> : null;
    return (
      <form
        className="@container flex flex-col gap-5"
        aria-labelledby="settings-title"
        onSubmit={(e) => {
          e.preventDefault();
          setMessage(null);
          save.mutate();
        }}
      >
        {/* Two columns by the room the form has, not the screen's: inside the setup wizard the
            form is narrower than on the project's page. */}
        <div className="grid items-start gap-x-10 gap-y-5 @2xl:grid-cols-2">
          {column(blocks.slice(0, half))}
          {column(blocks.slice(half))}
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={save.isPending}>
            {t('cases.settings.save')}
          </Button>
          <p role="status" aria-live="polite">
            {message}
          </p>
        </div>
      </form>
    );
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      {/* The tab already says where we are; the heading stays for screen readers. */}
      <h2 id="settings-title" className="sr-only">
        {t('cases.settings.title')}
      </h2>
      <Tabs.Root
        value={current}
        onValueChange={setSub}
        orientation="vertical"
        className={
          subs.length > 1 ? 'grid items-start gap-6 lg:grid-cols-[11rem_minmax(0,1fr)]' : undefined
        }
      >
        {/* Below 1024 px the topics are one "Section: … ▾" selector, so the form takes the whole
            width (R11); the list down the side comes back on wider screens. */}
        {subs.length > 1 ? (
          <label className="flex min-w-0 items-center gap-2 lg:hidden">
            <span className="shrink-0 font-medium text-slate-700">
              {t('cases.settings.section')}
            </span>
            <select
              className={`${controlCls} min-h-11 w-full max-w-sm py-2 font-medium`}
              value={current}
              onChange={(e) => setSub(e.target.value)}
              data-testid="settings-section-select"
            >
              {groups.map((g) => (
                <optgroup key={g.id} label={t(`cases.settings.groups.${g.id}`)}>
                  {g.subs.map((x) => (
                    <option key={x} value={x}>
                      {t(`cases.settings.tabs.${x}`)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        ) : null}
        {subs.length > 1 ? (
          <div
            role="group"
            aria-label={t('cases.settings.sections')}
            className="hidden flex-col gap-4 lg:sticky lg:top-4 lg:flex"
          >
            {groups.map((g) => (
              <div key={g.id} className="flex flex-col gap-1">
                <p id={`settings-group-${g.id}`} className="eyebrow px-3">
                  {t(`cases.settings.groups.${g.id}`)}
                </p>
                <Tabs.List
                  aria-labelledby={`settings-group-${g.id}`}
                  className="flex flex-col gap-1"
                >
                  {g.subs.map((x) => (
                    <Tabs.Trigger key={x} value={x} className={`${subTabCls} text-left`}>
                      {t(`cases.settings.tabs.${x}`)}
                    </Tabs.Trigger>
                  ))}
                </Tabs.List>
              </div>
            ))}
          </div>
        ) : null}
        <div className="min-w-0">
          <Tabs.Content value="assignment">
            {section(
              <>
                <div className="flex flex-col gap-1">
                  <label className="flex items-start gap-2 font-medium">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      aria-describedby="settings-reveal-help"
                      checked={form.revealToInterviewers}
                      onChange={(e) => setForm({ ...form, revealToInterviewers: e.target.checked })}
                    />
                    {t('cases.settings.reveal')}
                  </label>
                  <FoldedHelp id="settings-reveal-help" className="ml-6 max-w-prose">
                    {t('cases.settings.revealHelp')}
                  </FoldedHelp>
                </div>
                <fieldset
                  className="flex min-w-0 flex-col gap-1.5"
                  aria-describedby="settings-mode-help"
                >
                  <legend className="mb-1 font-medium">{t('cases.settings.mode')}</legend>
                  {modes.map((m) => (
                    <label key={m} className="flex items-start gap-2">
                      <input
                        type="radio"
                        name="assignment-mode"
                        className="mt-0.5"
                        value={m}
                        checked={form.assignmentMode === m}
                        onChange={() => setForm({ ...form, assignmentMode: m })}
                      />
                      {t(`cases.settings.${m}`)}
                    </label>
                  ))}
                  <FoldedHelp id="settings-mode-help" className="ml-6 max-w-prose">
                    {t('cases.settings.poolHelp')}
                  </FoldedHelp>
                </fieldset>
                <CaseExpiryEditor
                  value={form.fieldwork}
                  timezone={project.timezone ?? 'UTC'}
                  onChange={(fieldwork) => setForm({ ...form, fieldwork })}
                />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="phone">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-3" data-testid="cati-settings">
                  <legend className="mb-1 font-medium">{t('cati.settings.title')}</legend>
                  <div className="flex flex-wrap gap-4">
                    {(['from', 'to'] as const).map((k) => (
                      <label key={k} className="flex flex-col gap-1">
                        <span>
                          {k === 'from' ? t('cati.settings.hoursFrom') : t('cati.settings.hoursTo')}
                        </span>
                        <input
                          type="time"
                          className={`${controlCls} w-auto max-w-full`}
                          aria-describedby="settings-hours-help"
                          value={form.cati.callingHours[k]}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              cati: {
                                ...form.cati,
                                callingHours: { ...form.cati.callingHours, [k]: e.target.value },
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                    <label className="flex flex-col gap-1">
                      <span>{t('cati.settings.maxAttempts')}</span>
                      <input
                        type="number"
                        min={1}
                        max={50}
                        className={`${controlCls} w-24`}
                        value={form.cati.maxAttempts}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            cati: { ...form.cati, maxAttempts: Number(e.target.value) },
                          })
                        }
                      />
                    </label>
                  </div>
                  <FoldedHelp id="settings-hours-help" className="max-w-prose">
                    {t('cati.settings.hoursHelp')}
                  </FoldedHelp>
                  <fieldset className="flex min-w-0 flex-wrap gap-4">
                    <legend className="mb-1">{t('cati.settings.retry')}</legend>
                    {(['no_answer', 'busy', 'voicemail'] as const).map((k) => (
                      <label key={k} className="flex flex-col gap-1">
                        <span>{t(`cati.settings.${k}`)}</span>
                        <input
                          type="number"
                          min={1}
                          max={10080}
                          className={`${controlCls} w-24`}
                          value={form.cati.retryMinutes[k]}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              cati: {
                                ...form.cati,
                                retryMinutes: {
                                  ...form.cati.retryMinutes,
                                  [k]: Number(e.target.value),
                                },
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                  </fieldset>
                </fieldset>
                <ExitReasonsEditor
                  value={form.earlyExit}
                  onChange={(earlyExit) => setForm({ ...form, earlyExit })}
                />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="field">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="capi-settings">
                  <legend className="mb-1 font-medium">{t('cases.settings.capiTitle')}</legend>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={form.capi.gps === 'start_end'}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          capi: { ...form.capi, gps: e.target.checked ? 'start_end' : 'off' },
                        })
                      }
                    />
                    {t('cases.settings.gps')}
                  </label>
                  <label className="flex flex-col gap-1">
                    <span>{t('cases.settings.gpsNotice')}</span>
                    <textarea
                      className={`${controlCls} min-h-[3rem]`}
                      value={form.capi.gpsNotice}
                      maxLength={1000}
                      onChange={(e) =>
                        setForm({ ...form, capi: { ...form.capi, gpsNotice: e.target.value } })
                      }
                    />
                  </label>
                </fieldset>
                <fieldset className="flex min-w-0 flex-col gap-1.5" data-testid="fieldwork-fields">
                  <legend className="mb-1 font-medium">{t('cases.settings.fieldworkTitle')}</legend>
                  <FoldedHelp className="max-w-prose">
                    {t('cases.settings.fieldworkHelp')}
                  </FoldedHelp>
                  {personalFields.map((f) => {
                    const chosen = form.capi.fieldworkFields;
                    return (
                      <label key={f.name} className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={chosen.includes(f.name)}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              capi: {
                                ...form.capi,
                                fieldworkFields: e.target.checked
                                  ? [...chosen, f.name]
                                  : chosen.filter((x) => x !== f.name),
                              },
                            })
                          }
                        />
                        <span>
                          {f.label ?? f.name}
                          {f.label ? (
                            <span className="ml-1 font-mono text-xs text-slate-500">{f.name}</span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                  {Array.isArray(sampleFields.data) && !personalFields.length ? (
                    <p className="text-slate-600">{t('cases.settings.fieldworkNone')}</p>
                  ) : null}
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={!!form.capi.fieldworkAddress}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          capi: { ...form.capi, fieldworkAddress: e.target.checked },
                        })
                      }
                    />
                    {t('cases.settings.fieldworkAddress')}
                  </label>
                </fieldset>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="audio-settings">
                  <legend className="mb-1 font-medium">{t('cases.settings.audioTitle')}</legend>
                  <FoldedHelp className="max-w-prose">{t('cases.settings.audioHelp')}</FoldedHelp>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={form.audio.enabled}
                      onChange={(e) =>
                        setForm({ ...form, audio: { ...form.audio, enabled: e.target.checked } })
                      }
                    />
                    {t('cases.settings.audioEnabled')}
                  </label>
                  {form.audio.enabled ? (
                    <>
                      <label className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={100}
                          className={`${controlCls} w-24`}
                          value={form.audio.samplePercent}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              audio: { ...form.audio, samplePercent: Number(e.target.value) },
                            })
                          }
                        />
                        {t('cases.settings.audioPercent')}
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          className={`${controlCls} w-24`}
                          value={form.audio.retentionDays}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              audio: { ...form.audio, retentionDays: Number(e.target.value) },
                            })
                          }
                        />
                        {t('cases.settings.audioRetention')}
                      </label>
                      <label className="flex flex-col gap-1">
                        <span>
                          {t('cases.settings.audioConsent', { version: form.audio.consentVersion })}
                        </span>
                        <textarea
                          className={`${controlCls} min-h-[6rem]`}
                          value={form.audio.consentText}
                          maxLength={2000}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              audio: { ...form.audio, consentText: e.target.value },
                            })
                          }
                        />
                      </label>
                    </>
                  ) : null}
                </fieldset>
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="paper">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="papi-settings">
                  <legend className="mb-1 font-medium">{t('papi.settings.title')}</legend>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={form.papi.doubleEntry}
                      onChange={(e) =>
                        setForm({ ...form, papi: { ...form.papi, doubleEntry: e.target.checked } })
                      }
                    />
                    {t('papi.settings.doubleEntry')}
                  </label>
                </fieldset>
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="review">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="review-settings">
                  <legend className="mb-1 font-medium">{t('review.settings.title')}</legend>
                  {(
                    [
                      ['sample', 'samplePercent', 1, 0, 100],
                      ['speeding', 'speedingMsPerQuestion', 1000, 0, 600],
                      ['straight', 'straightlineMinItems', 1, 2, 100],
                    ] as const
                  ).map(([label, key, scale, min, max]) => (
                    <label key={key} className="flex items-center gap-2">
                      <input
                        type="number"
                        min={min}
                        max={max}
                        step={scale === 1000 ? 0.1 : 1}
                        className={`${controlCls} w-24`}
                        value={form.review[key] / scale}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            review: {
                              ...form.review,
                              [key]: Math.round(Number(e.target.value) * scale),
                            },
                          })
                        }
                      />
                      {t(`review.settings.${label}`)}
                    </label>
                  ))}
                  {(
                    [
                      ['shortPageShare', 'shortPageShare', 100, 5, 100],
                      ['clusterMetres', 'clusterMetres', 1, 5, 5000],
                      ['clusterMin', 'clusterMinInterviews', 1, 2, 100],
                    ] as const
                  ).map(([label, key, scale, min, max]) => (
                    <label key={key} className="flex items-center gap-2">
                      <input
                        type="number"
                        min={min}
                        max={max}
                        className={`${controlCls} w-24`}
                        value={Math.round(form.review.risk[key] * scale)}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            review: {
                              ...form.review,
                              risk: { ...form.review.risk, [key]: Number(e.target.value) / scale },
                            },
                          })
                        }
                      />
                      {t(`review.settings.${label}`)}
                    </label>
                  ))}
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={form.review.rejectReopensCase}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          review: { ...form.review, rejectReopensCase: e.target.checked },
                        })
                      }
                    />
                    {t('review.settings.rejectReopens')}
                  </label>
                </fieldset>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="approval-settings">
                  <legend className="mb-1 font-medium">{t('cases.settings.approvalTitle')}</legend>
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={form.publishApproval.required}
                      onChange={(e) =>
                        setForm({ ...form, publishApproval: { required: e.target.checked } })
                      }
                    />
                    {t('cases.settings.approvalRequired')}
                  </label>
                  <FoldedHelp className="max-w-prose">
                    {t('cases.settings.approvalHelp')}
                  </FoldedHelp>
                </fieldset>
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="fieldwork" className="flex flex-col gap-8">
            {canUpdate &&
              section(
                <>
                  <fieldset
                    className="flex min-w-0 flex-col gap-2"
                    data-testid="fieldwork-settings"
                  >
                    <legend className="mb-1 font-medium">{t('analysis.settings.title')}</legend>
                    {/* The label above its box, like the dates: a long label beside a narrow box
                        broke into a column of words in a narrow layout (the setup wizard). */}
                    <label className="flex flex-col gap-1">
                      {t('analysis.settings.target')}
                      <input
                        type="number"
                        min={0}
                        className={`${controlCls} w-28`}
                        value={form.fieldwork.targetCompletes ?? ''}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            fieldwork: {
                              ...form.fieldwork,
                              targetCompletes:
                                e.target.value === '' ? null : Math.max(0, Number(e.target.value)),
                            },
                          })
                        }
                      />
                    </label>
                    <div className="flex flex-wrap gap-4">
                      {(['startsOn', 'endsOn'] as const).map((k) => (
                        <label key={k} className="flex flex-col gap-1">
                          {t(`analysis.settings.${k}`)}
                          <input
                            type="date"
                            className={`${controlCls} w-auto max-w-full`}
                            value={form.fieldwork[k] ?? ''}
                            {...(k === 'endsOn' && form.fieldwork.startsOn
                              ? { min: form.fieldwork.startsOn }
                              : {})}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                fieldwork: { ...form.fieldwork, [k]: e.target.value || null },
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                    <FoldedHelp className="max-w-prose">
                      {t('analysis.settings.planHelp')}
                    </FoldedHelp>
                  </fieldset>
                </>,
              )}
            <GoalsSection projectId={project.id} manage />
          </Tabs.Content>
          <Tabs.Content value="shortcuts">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="shortcut-settings">
                  <legend className="mb-1 font-medium">
                    {t('interview.shortcutSettings.title')}
                  </legend>
                  <div className="flex flex-wrap gap-4">
                    {(['dontKnow', 'refused'] as const).map((k) => (
                      <label key={k} className="flex flex-col gap-1">
                        {t(`interview.shortcutSettings.${k}`)}
                        <select
                          className={controlCls}
                          value={form.shortcuts[k]}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              shortcuts: {
                                ...form.shortcuts,
                                [k]: e.target.value as typeof form.shortcuts.dontKnow,
                              },
                            })
                          }
                        >
                          {FUNCTION_KEYS.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                    {(['note', 'navigator', 'pause'] as const).map((k) => (
                      <label key={k} className="flex flex-col gap-1">
                        {t(`interview.shortcutSettings.${k}`)}
                        <span className="flex items-center gap-1">
                          Ctrl +
                          <input
                            className={`${controlCls} w-14 uppercase`}
                            maxLength={1}
                            pattern="[A-Za-z]"
                            required
                            value={form.shortcuts[k]}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                shortcuts: { ...form.shortcuts, [k]: e.target.value.toLowerCase() },
                              })
                            }
                          />
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="cleaning">
            {section(
              <>
                <CleaningEditor
                  value={form.cleaning}
                  fields={
                    Array.isArray(sampleFields.data) ? sampleFields.data.map((f) => f.name) : []
                  }
                  onChange={(cleaning) => setForm({ ...form, cleaning })}
                />
                <ContactRulesEditor
                  value={form.contactRules}
                  onChange={(contactRules) => setForm({ ...form, contactRules })}
                />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="privacy">
            {section(
              <>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="basis-settings">
                  <legend className="mb-1 font-medium">{t('cases.privacy.basisTitle')}</legend>
                  <FoldedHelp className="max-w-prose">{t('cases.privacy.basisHelp')}</FoldedHelp>
                  <BasisGuide />
                  {(['phone', 'visit'] as const).map((ch) => (
                    <div key={ch} className="flex flex-col gap-1">
                      <label className="flex flex-wrap items-center gap-2">
                        <span className="w-48">
                          {t(`cases.privacy.basis${ch === 'phone' ? 'Phone' : 'Visit'}`)}
                        </span>
                        <select
                          className={`${controlCls} w-auto max-w-full`}
                          aria-describedby={`basis-meaning-${ch}`}
                          value={form.contactBasis[ch] ?? ''}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              contactBasis: {
                                ...form.contactBasis,
                                [ch]: (e.target.value || null) as LawfulBasis | null,
                              },
                            })
                          }
                        >
                          <option value="">
                            {t(
                              ch === 'phone'
                                ? 'cases.privacy.basisNone'
                                : 'cases.privacy.basisNoneVisit',
                            )}
                          </option>
                          {LAWFUL_BASES.map((b) => (
                            <option key={b} value={b}>
                              {t(`cawi.settings.bases.${b}`)}
                            </option>
                          ))}
                        </select>
                        {form.contactBasis[ch] === null ? (
                          <span role="alert" className="text-sm font-medium text-amber-ink-900">
                            {t('cases.privacy.basisMissing')}
                          </span>
                        ) : null}
                      </label>
                      <BasisMeaning basis={form.contactBasis[ch]} id={`basis-meaning-${ch}`} />
                    </div>
                  ))}
                </fieldset>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="retention-settings">
                  <legend className="mb-1 font-medium">{t('cases.privacy.retentionTitle')}</legend>
                  <label className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      className={`${controlCls} w-28`}
                      value={form.retention.anonymiseAfterDays ?? ''}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          retention: {
                            anonymiseAfterDays:
                              e.target.value === '' ? null : Math.max(1, Number(e.target.value)),
                          },
                        })
                      }
                    />
                    {t('cases.privacy.retentionDays')}
                  </label>
                  <div
                    className="flex flex-wrap items-center gap-2"
                    role="group"
                    aria-label={t('cases.privacy.retentionSuggested')}
                  >
                    <span className="whitespace-nowrap text-slate-600">
                      {t('cases.privacy.retentionSuggested')}
                    </span>
                    {/* The choices wrap together, never one alone on a line of its own. */}
                    <span className="flex flex-nowrap gap-2">
                      {RETENTION_CHOICES.map((d) => (
                        <button
                          key={d}
                          type="button"
                          className={`${smallBtn} whitespace-nowrap`}
                          aria-pressed={form.retention.anonymiseAfterDays === d}
                          onClick={() => setForm({ ...form, retention: { anonymiseAfterDays: d } })}
                        >
                          {t('cases.privacy.retentionChoice', { count: d })}
                        </button>
                      ))}
                    </span>
                  </div>
                  <FoldedHelp className="max-w-prose">
                    {t('cases.privacy.retentionHelp')}
                  </FoldedHelp>
                  {form.retention.anonymiseAfterDays === null ? (
                    <p
                      role="alert"
                      className="flex max-w-prose items-center font-medium text-amber-ink-900"
                    >
                      {t('cases.privacy.retentionNoneShort')}
                      <InfoTip
                        id="retention-none"
                        term={t('cases.privacy.retentionNoneShort')}
                        text={t('cases.privacy.retentionNone')}
                        align="start"
                      />
                    </p>
                  ) : (
                    <RetentionPreview
                      projectId={project.id}
                      days={form.retention.anonymiseAfterDays}
                    />
                  )}
                </fieldset>
                <fieldset className="flex min-w-0 flex-col gap-2" data-testid="notice-settings">
                  <legend className="mb-1 font-medium">{t('cases.privacy.noticeTitle')}</legend>
                  <FoldedHelp className="max-w-prose">{t('cases.privacy.noticeHelp')}</FoldedHelp>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.notice.required}
                      onChange={(e) =>
                        setForm({ ...form, notice: { ...form.notice, required: e.target.checked } })
                      }
                    />
                    {t('cases.privacy.noticeRequired')}
                  </label>
                  {/* The box beside its words (they wrap next to it), then the age. */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 flex-none"
                        checked={form.notice.minAge !== null}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            notice: { ...form.notice, minAge: e.target.checked ? 18 : null },
                          })
                        }
                      />
                      <span>{t('cases.privacy.minAge')}</span>
                    </label>
                    {form.notice.minAge !== null ? (
                      <input
                        type="number"
                        min={5}
                        max={30}
                        aria-label={t('cases.privacy.minAgeValue')}
                        className={`${controlCls} w-20`}
                        value={form.notice.minAge}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            notice: {
                              ...form.notice,
                              minAge: Math.min(30, Math.max(5, Number(e.target.value) || 18)),
                            },
                          })
                        }
                      />
                    ) : null}
                  </div>
                  <FoldedHelp className="max-w-prose">{t('cases.privacy.minAgeHelp')}</FoldedHelp>
                </fieldset>
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="look">
            <BrandingSettings project={project} />
          </Tabs.Content>
          <Tabs.Content value="status">
            <ProjectStatusSection project={project} />
          </Tabs.Content>
          <Tabs.Content value="web">
            <CawiProjectSettings project={project} />
          </Tabs.Content>
        </div>
      </Tabs.Root>
    </div>
  );
}
