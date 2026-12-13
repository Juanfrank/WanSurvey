import { useQueryClient } from '@tanstack/react-query';
import type { ProjectSettings } from '@wansurvey/schema';
import * as Tabs from '@radix-ui/react-tabs';
import { Children, Fragment, isValidElement, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import type { Project } from '../types/project.js';
import { projectModes } from '../modes.js';
import { controlCls } from '../ui/fields.js';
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
import { queryKeys, useSaveMutation } from '../queries.js';
import { ApprovalSettings } from './settings/ApprovalSettings.js';
import { AssignmentModeSetting } from './settings/AssignmentModeSetting.js';
import { AudioSettings } from './settings/AudioSettings.js';
import { BasisSettings } from './settings/BasisSettings.js';
import { CapiSettings } from './settings/CapiSettings.js';
import { CatiSettings } from './settings/CatiSettings.js';
import { FieldworkFieldsSettings } from './settings/FieldworkFieldsSettings.js';
import { FieldworkPlanSettings } from './settings/FieldworkPlanSettings.js';
import { NoticeSettings } from './settings/NoticeSettings.js';
import { PapiSettings } from './settings/PapiSettings.js';
import { RetentionSettings } from './settings/RetentionSettings.js';
import { ReviewSettings } from './settings/ReviewSettings.js';
import { RevealSetting } from './settings/RevealSetting.js';
import { ShortcutSettings } from './settings/ShortcutSettings.js';
import { useJump, useSaveTogether, useUnsaved } from '../wizard/unsaved.js';

/** The settings topic of each mode, in the order the modes group lists them. */
const MODE_TOPICS = [
  ['CATI', 'phone'],
  ['CAPI', 'field'],
  ['CAWI', 'web'],
  ['PAPI', 'paper'],
] as const;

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
  const together = useSaveTogether();
  const sampleFields = useSampleFields(project.id);
  useEffect(() => setForm(project.settings), [project.settings]);
  const save = useSaveMutation({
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
      // Saved with the setup step's one button, that button says so.
      if (!together) setMessage({ key: 'cases.settings.saved' });
    },
    setNote: setMessage,
  });
  // In the project setup: changes not saved are reported, so leaving the step asks first; on the
  // Settings step one button saves this form and the one above it.
  const withoutSetup = ({ setup: _setup, ...rest }: ProjectSettings) => rest;
  const dirty =
    JSON.stringify(withoutSetup(form)) !== JSON.stringify(withoutSetup(project.settings));
  useUnsaved('project-settings', dirty, {
    save: () =>
      save.mutateAsync().then(
        () => true,
        () => false,
      ),
    discard: () => setForm(project.settings),
  });
  const modes = projectModes(project.modesEnabled);
  const canWeb = useCan('cawi.waves', project.id);
  // Supervisors who set goals but do not configure the project see only the goals.
  const canUpdate = useCan('projects.update', project.id);
  // The topic of each mode, for the modes the project runs (the web one for those who send its
  // invitations); the others are named in a note, so a face-to-face project is not asked about
  // calling hours.
  const modeTopics = MODE_TOPICS.filter(
    ([m, sub]) => modes.includes(m) && (sub !== 'web' || canWeb),
  );
  const unusedModes = canUpdate && !only ? MODE_TOPICS.filter(([m]) => !modes.includes(m)) : [];
  // Topics in groups, listed down the side: the operation, the modes, the brand and privacy.
  const groups: { id: string; subs: string[] }[] = (
    canUpdate
      ? [
          { id: 'operation', subs: ['assignment', 'review', 'cleaning', 'fieldwork', 'status'] },
          { id: 'modes', subs: modeTopics.map(([, sub]) => sub) },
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
  // Asked from the setup's "Still missing": the topic that holds the field.
  const jump = useJump();
  useEffect(() => {
    if (jump?.topic && subs.includes(jump.topic)) setSub(jump.topic);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each request once
  }, [jump?.tick]);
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
          {together ? null : (
            <Button type="submit" disabled={save.isPending}>
              {t('cases.settings.save')}
            </Button>
          )}
          <p role="status" aria-live="polite">
            {message}
          </p>
        </div>
      </form>
    );
  };

  // The modes the project does not run, named once so their missing topics are not a puzzle.
  // On a phone under the topic selector, on wider screens under the topics' list.
  const unusedNote = (cls: string, testId?: string) =>
    unusedModes.length ? (
      <p className={`text-xs text-slate-600 ${cls}`} data-testid={testId}>
        {t('cases.settings.unusedModes', {
          modes: unusedModes.map(([, sub]) => t(`cases.settings.tabs.${sub}`)).join(', '),
        })}
      </p>
    ) : null;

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
        {subs.length > 1 ? unusedNote('max-w-prose lg:hidden') : null}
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
            {unusedNote('px-3', 'settings-unused-modes')}
          </div>
        ) : null}
        <div className="min-w-0">
          <Tabs.Content value="assignment">
            {section(
              <>
                <RevealSetting form={form} setForm={setForm} />
                <AssignmentModeSetting form={form} setForm={setForm} />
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
                <CatiSettings form={form} setForm={setForm} />
                <ExitReasonsEditor
                  languages={project.languages}
                  value={form.earlyExit}
                  onChange={(earlyExit) => setForm({ ...form, earlyExit })}
                />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="field">
            {section(
              <>
                <CapiSettings form={form} setForm={setForm} />
                <FieldworkFieldsSettings form={form} setForm={setForm} projectId={project.id} />
                <AudioSettings form={form} setForm={setForm} />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="paper">
            {section(
              <>
                <PapiSettings form={form} setForm={setForm} />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="review">
            {section(
              <>
                <ReviewSettings form={form} setForm={setForm} />
                <ApprovalSettings form={form} setForm={setForm} />
              </>,
            )}
          </Tabs.Content>
          <Tabs.Content value="fieldwork" className="flex flex-col gap-8">
            {canUpdate &&
              section(
                <>
                  <FieldworkPlanSettings form={form} setForm={setForm} />
                </>,
              )}
            <GoalsSection projectId={project.id} manage />
          </Tabs.Content>
          <Tabs.Content value="shortcuts">
            {section(
              <>
                <ShortcutSettings form={form} setForm={setForm} />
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
                <BasisSettings form={form} setForm={setForm} modes={modes} />
                <RetentionSettings form={form} setForm={setForm} projectId={project.id} />
                <NoticeSettings form={form} setForm={setForm} />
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
