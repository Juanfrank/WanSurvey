import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { buildModel, compile, type CompiledQuestionnaire } from '@wansurvey/logic';
import { MODES, type Mode, must } from '@wansurvey/schema';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { DiagnosticsPanel, ScenariosPanel } from '../preview/panels.js';
import { PreviewWorkbench } from '../preview/PreviewPage.js';
import { usePreview } from '../preview/usePreview.js';
import { DataTable } from '../routes/DataTable.js';
import { MoreMenu } from '../routes/MoreMenu.js';
import { useDrawer, useMedia } from '../routes/SideDrawer.js';
import { Button, Card, Drawer } from '../routes/ui.js';
import { OverflowTabList, tabCls, type TrailingLink } from '../routes/tabs.js';
import { HeaderMore, PageHeader } from '../routes/PageHeader.js';
import { PublishIcon } from '../routes/icons.js';
import { TypeEnvContext } from './context.js';
import { Dialog } from '../ui/Dialog.js';
import { FoldHintsContext, smallBtn } from '../ui/fields.js';
import { EditingLanguageContext, SourceLanguageContext } from './localized.js';
import { download, useApiScenarios, useRetire, useVersions } from './hooks.js';
import { useCan } from '../ui/useCan.js';
import { ItemEditor } from './ItemEditor.js';
import { initials, Outline, SETTINGS_ID } from './Outline.js';
import { focusOutlineRow, outlineGrid, OutlinePane, useOutlineLayout } from './OutlinePane.js';
import { PipeVariablesContext } from './PipeAssist.js';
import { PublishDialog } from './PublishDialog.js';
import { RoutingMap } from './RoutingMap.js';
import { CommentsPanel, openCounts, useComments } from './CommentsPanel.js';
import { ComparePanel } from './ComparePanel.js';
import { InsertFromLibraryDialog, SaveToLibraryDialog } from './LibraryDialogs.js';
import { useCollab } from './useCollab.js';
import { SETTINGS_PARTS, SettingsEditor, type SettingsPart } from './SettingsEditor.js';
import { flatten, isSection, locate, type Draft } from './tree.js';
import { iconKeyOf, KindIcon } from './kinds.js';
import { useDraft, type DraftApi } from './useDraft.js';
import { useRouting } from './useRouting.js';
import { caseVariables, nodeName, variablesOf, type SampleField } from './vars.js';
import { localiseDiagnostic, useNote } from '../i18n-messages.js';
import { dateTime, timeOnly } from '../format.js';
import { useProject } from '../queries.js';
import { useConfirm } from '../ui/confirm.js';

const TOPS = ['design', 'settings'] as const;
type Top = (typeof TOPS)[number];
const DESIGN_SUBS = ['design', 'routing', 'preview', 'scenarios', 'versions'] as const;
type DesignSub = (typeof DESIGN_SUBS)[number];
const has = <T extends string>(list: readonly T[], v: string | undefined): v is T =>
  !!v && (list as readonly string[]).includes(v);

/**
 * A questionnaire in tabs on two levels: Design (form, flow, preview, scenarios, versions) and
 * Settings (by topic). The place is in the address. Its web survey and paper forms are in the
 * project's Distribution tab, linked from here.
 */
export function DesignerPage() {
  const { projectId, qid } = useParams({ from: '/app/projects/$projectId/questionnaires/$qid' });
  const { t } = useTranslation();
  const d = useDraft(projectId, qid);
  // Disabled or completed: said at the top (it can still be edited and published).
  const qList = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<{ id: string; state: string }[]>(`/projects/${projectId}/questionnaires`),
  });
  const qState = qList.data?.find((x) => x.id === qid)?.state;
  const canEdit = useCan('questionnaires.edit', projectId);
  const canPublish = useCan('questionnaires.publish', projectId);
  const search = useSearch({ from: '/app/projects/$projectId/questionnaires/$qid' });
  const navigate = useNavigate();
  const top: Top = has(TOPS, search.tab) ? search.tab : 'design';
  const tab: DesignSub = top === 'design' && has(DESIGN_SUBS, search.sub) ? search.sub : 'design';
  const settingsPart: SettingsPart =
    top === 'settings' && has(SETTINGS_PARTS, search.sub) ? search.sub : 'general';
  const go = (t: Top, sub?: string) =>
    void navigate({
      to: '.',
      search: (s: Record<string, unknown>) => ({ ...s, tab: t, sub }),
      replace: true,
    });
  const setTab = (sub: string) => go('design', sub);
  const canWeb = useCan('cawi.waves', projectId);
  const canKey = useCan('dataentry.key', projectId);
  const canReviewForms = useCan('interviews.review', projectId);
  const canCasesAll = useCan('cases.read_all', projectId);
  const canPaper = canKey || canReviewForms || canCasesAll;
  // The distribution used to be a tab here; old addresses go to the project's Distribution tab.
  useEffect(() => {
    if (search.tab !== 'distribution') return;
    void navigate({
      to: '/projects/$projectId',
      params: { projectId },
      search: {
        tab: search.sub === 'paper' ? 'paper' : 'web',
        q: qid,
        ...(search.notice ? { notice: search.notice } : {}),
      },
      replace: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the address asks for it
  }, [search.tab]);
  const [selected, setSelected] = useState(SETTINGS_ID);
  const [renameTick, setRenameTick] = useState(0);
  const [publishing, setPublishing] = useState(false);
  // Where the open tab's topics go: in the row of Design / Settings.
  const [subSlot, setSubSlot] = useState<HTMLElement | null>(null);
  const [message, setMessage] = useNote();
  const [notice, setNotice] = useNote();
  const [libraryAt, setLibraryAt] = useState<{ after: string | null; inside: boolean } | null>(
    null,
  );
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const editorRef = useRef<HTMLElement>(null);
  const outline = useDrawer('ws.outline.pinned');
  // Pinned column or rail from 1024 px, a docked column on a tablet, a sheet on a phone.
  const outlineLayout = useOutlineLayout(outline);
  // On a phone the questionnaire's name is text cut with "…" until it is tapped to edit.
  const phoneBar = useMedia('(max-width: 639px)');
  const [editingName, setEditingName] = useState(false);
  // The outline's folded rows, kept while the phone's sheet is closed.
  const outlineFolded = useState<ReadonlySet<string>>(new Set());
  // The sticky toolbar's height (it wraps when narrow): the pinned outline sticks just under it.
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  // The toolbar is its own sticky row from 1024 px; below, its tools go to the top row.
  const wideTools = useMedia('(min-width: 1024px)');
  const [toolbarH, setToolbarH] = useState(0);
  useEffect(() => {
    if (!toolbar) setToolbarH(0);
    if (!toolbar || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setToolbarH(toolbar.offsetHeight));
    ro.observe(toolbar);
    return () => ro.disconnect();
  }, [toolbar]);
  // Alt+O, anywhere on the Design tab: the outline (opens the drawer when it is not pinned,
  // closes it when open, and puts focus on the current row).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyO' || tab !== 'design') return;
      if (top !== 'design') return;
      e.preventDefault();
      // Docked beside the editor (a tablet), it is always there: only the focus goes to it.
      if (outlineLayout !== 'docked' && outlineLayout !== 'pinned') {
        if (outline.open) return outline.setOpen(false);
        outline.setOpen(true);
      }
      requestAnimationFrame(focusOutlineRow);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [outline, outlineLayout, tab, top]);
  const canComment = useCan('questionnaires.comment', projectId) || canEdit;
  const comments = useComments(projectId, qid);
  const commentCounts = useMemo(() => openCounts(comments.data), [comments.data]);
  // The selected item's comments open in a side panel, from a button in the editor's header.
  const [commentsOpen, setCommentsOpen] = useState(false);
  const openOnItem = commentCounts.get(selected === SETTINGS_ID ? '' : selected) ?? 0;
  const commentsLabel = t('designer.comments.open', { count: openOnItem });
  const editors = useCollab(projectId, qid, d, selected === SETTINGS_ID ? null : selected, (m) => {
    setMessage(m);
    setNotice(m);
  });
  const others = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of editors) if (e.itemId) m.set(e.itemId, [...(m.get(e.itemId) ?? []), e.name]);
    return m;
  }, [editors]);
  const sameItem = others.get(selected);

  const draft = d.draft;
  // Questionnaire texts are edited one language at a time; the default language first.
  const [editLang, setEditLang] = useState<string | null>(null);
  const lang =
    editLang && draft?.languages.includes(editLang) ? editLang : (draft?.defaultLanguage ?? 'es');
  // The project's sample fields are offered as case.* in conditions.
  const project = useProject(projectId);
  const sampleFields = useQuery({
    queryKey: ['sample-fields', projectId],
    queryFn: () => api<SampleField[]>(`/projects/${projectId}/sample-fields`),
    retry: false,
  });
  const variables = useMemo(
    () => (draft ? [...variablesOf(draft, lang), ...caseVariables(sampleFields.data ?? [])] : []),
    [draft, lang, sampleFields.data],
  );
  const routing = useRouting(d);
  const typeVars = useMemo(
    () => (d.questionnaire ? buildModel(d.questionnaire).vars : null),
    [d.questionnaire],
  );
  const errorsById = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of d.diagnostics)
      if (x.severity === 'error' && x.itemId) m.set(x.itemId, (m.get(x.itemId) ?? 0) + 1);
    return m;
  }, [d.diagnostics]);
  const errorCount = d.diagnostics.filter((x) => x.severity === 'error').length;
  const problemsById = useMemo(() => {
    const m = new Map<string, { errors: number; warnings: number }>();
    for (const x of d.diagnostics) {
      if (!x.itemId) continue;
      const p = m.get(x.itemId) ?? { errors: 0, warnings: 0 };
      if (x.severity === 'error') p.errors++;
      else p.warnings++;
      m.set(x.itemId, p);
    }
    return m;
  }, [d.diagnostics]);
  const [highlight, setHighlight] = useState(false);

  // Start on the first section once loaded.
  useEffect(() => {
    if (draft && selected === SETTINGS_ID && draft.sections[0]) setSelected(draft.sections[0].id);
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the document changes, not on every edit
  }, [d.doc?.id]);

  if (d.error) return <p role="alert">{t('designer.loadFailed')}</p>;
  if (!draft || !d.doc) return <p aria-busy="true">{t('designer.loading')}</p>;

  // Its web survey or paper forms, in the project's Distribution tab, for who works on them.
  const modes = draft.modes ?? ['CAPI', 'CATI', 'CAWI', 'PAPI'];
  const distributionSub =
    canWeb && modes.includes('CAWI')
      ? 'web'
      : canPaper && modes.includes('PAPI')
        ? 'paper'
        : undefined;
  // The link to them sits at the right end of the topics' row, or in its "More" when it does
  // not fit there.
  const distributionCls =
    'touch-link whitespace-nowrap py-1 text-xs font-medium text-indigo-ink-700 hover:underline';
  const toDistribution: TrailingLink | undefined = distributionSub
    ? {
        label: t('designer.top.distributionLink'),
        hint: t('designer.top.distributionHint'),
        className: distributionCls,
        onSelect: () =>
          void navigate({
            to: '/projects/$projectId',
            params: { projectId },
            search: { tab: distributionSub, q: qid },
          }),
        node: (
          <Link
            to="/projects/$projectId"
            params={{ projectId }}
            search={{ tab: distributionSub, q: qid }}
            title={t('designer.top.distributionHint')}
            className={distributionCls}
            data-testid="designer-distribution-link"
          >
            {t('designer.top.distributionLink')}
          </Link>
        ),
      }
    : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || !canEdit) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) {
      e.preventDefault();
      d.undo();
    } else if ((k === 'z' && e.shiftKey) || k === 'y') {
      e.preventDefault();
      d.redo();
    } else if (k === 's') {
      e.preventDefault();
      void d.save();
    }
  };

  // The questionnaire's tools: in the sticky toolbar from 1024 px, on the breadcrumb's line
  // below it, and on a phone the undo, redo and publish buttons in the top bar.
  const langTool = (
    <>
      {draft.languages.length > 1 ? (
        <label className="flex items-center gap-2 text-sm" title={t('designer.contentLanguage')}>
          <span className="sr-only">{t('designer.contentLanguage')}</span>
          <select
            className="rounded-md border border-slate-300 bg-white px-2 py-1"
            value={lang}
            onChange={(e) => setEditLang(e.target.value)}
          >
            {/* Codes only, to keep the row short: while translating, each text
          shows the default language's original beside it. */}
            {draft.languages.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </>
  );
  const undoTools = (
    <>
      {canEdit ? (
        <>
          {/* Undo and redo as two arrows, named and titled (Ctrl+Z, Ctrl+Y). */}
          <button
            type="button"
            className={`${smallBtn} px-2`}
            disabled={!d.canUndo}
            onClick={d.undo}
            aria-label={t('designer.undo')}
            title={`${t('designer.undo')} (Ctrl+Z)`}
          >
            <span aria-hidden="true">↶</span>
          </button>
          <button
            type="button"
            className={`${smallBtn} px-2`}
            disabled={!d.canRedo}
            onClick={d.redo}
            aria-label={t('designer.redo')}
            title={`${t('designer.redo')} (Ctrl+Y)`}
          >
            <span aria-hidden="true">↷</span>
          </button>
        </>
      ) : null}
    </>
  );
  const publishTool = (
    <>
      {canPublish ? (
        <Button
          type="button"
          onClick={() => setPublishing(true)}
          disabled={d.status === 'conflict'}
        >
          {t('designer.publish.open')}
        </Button>
      ) : null}
    </>
  );
  const tools = (
    <>
      {langTool}
      <SaveStatus status={d.status} />
      {undoTools}
      {publishTool}
    </>
  );

  const focusEditor = () => {
    outline.setOpen(false);
    const go = () => {
      const first = editorRef.current?.querySelector<HTMLElement>(
        'input:not([type=hidden]), select, textarea, button[role=tab]',
      );
      (first ?? editorRef.current)?.focus();
    };
    go();
    // The phone's sheet gives the focus back to its button as it closes: after that.
    if (outlineLayout === 'sheet') requestAnimationFrame(go);
  };

  return (
    <TypeEnvContext.Provider value={typeVars}>
      <PipeVariablesContext.Provider value={variables}>
        <EditingLanguageContext.Provider value={lang}>
          <SourceLanguageContext.Provider value={draft.defaultLanguage}>
            <FoldHintsContext.Provider value={true}>
              <div
                className="flex flex-col gap-4"
                onKeyDown={onKeyDown}
                style={
                  toolbarH ? ({ '--sticky-top': `${toolbarH + 8}px` } as CSSProperties) : undefined
                }
              >
                {/* The breadcrumb, with the questionnaire's name as the h1 (editable), beside the account. */}
                <PageHeader
                  nowrap
                  parents={[
                    <Link
                      key="all"
                      to="/projects"
                      title={t('designer.projects')}
                      className="hover:underline"
                    >
                      {t('designer.projects')}
                    </Link>,
                    <Link
                      key="p"
                      to="/projects/$projectId"
                      params={{ projectId }}
                      title={project.data?.name}
                      className="hover:underline"
                    >
                      {project.data?.name ?? t('designer.project')}
                    </Link>,
                  ]}
                  title={
                    <>
                      {/* The name is said once: here, as the page's h1, and edited in place (the
                      toolbar below does not repeat it). It grows with the name and is cut short
                      with "…" when the row has no room (shown whole on pointing). */}
                      {canEdit ? (
                        <NameField
                          name={d.name}
                          onRename={d.rename}
                          compact={phoneBar}
                          editing={editingName}
                          onEditing={setEditingName}
                        />
                      ) : (
                        <span className="truncate" title={d.name}>
                          {d.name || t('designer.untitled')}
                        </span>
                      )}
                      {/* Not shown: lets the breadcrumb measure itself again when the name
                      changes (an input has no text of its own). */}
                      <span hidden>{d.name}</span>
                    </>
                  }
                  actions={wideTools ? null : tools}
                  // No "‹" in the phone's bar: ☰ leads to the project, and the name keeps the
                  // room (it was cut to a few letters).
                  phoneBack={false}
                  // On a phone's bar, at most two actions beside the name (R3): Publish, with a
                  // short word, and «⋯» with undo, redo and the content language; before them
                  // the save state as a dot, only when it is not "saved".
                  phoneActions={
                    // While the name is edited on a phone, it has the bar to itself.
                    wideTools || editingName ? null : (
                      <>
                        {d.status === 'saved' ? null : <SaveStatus status={d.status} dot />}
                        {canPublish ? (
                          // An icon named "Publish": a word would leave the name 5 letters.
                          <Button
                            type="button"
                            className="grid h-10 w-10 flex-none place-items-center px-0! py-0!"
                            onClick={() => setPublishing(true)}
                            disabled={d.status === 'conflict'}
                            aria-label={t('designer.publish.short')}
                            title={t('designer.publish.short')}
                          >
                            <PublishIcon className="h-5 w-5" />
                          </Button>
                        ) : null}
                        <HeaderMore label={t('designer.barMore')}>
                          {canEdit ? (
                            <>
                              <MenuUndo
                                sign="↶"
                                label={t('designer.undo')}
                                disabled={!d.canUndo}
                                onClick={d.undo}
                              />
                              <MenuUndo
                                sign="↷"
                                label={t('designer.redo')}
                                disabled={!d.canRedo}
                                onClick={d.redo}
                              />
                            </>
                          ) : null}
                          {langTool}
                        </HeaderMore>
                      </>
                    )
                  }
                />
                {qState && qState !== 'active' ? (
                  <p
                    role="status"
                    data-testid="q-state-banner"
                    className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
                  >
                    {t(`designer.qActions.banner.${qState}`)}
                  </p>
                ) : null}
                {/* From 1024 px, one toolbar on every tab, kept at the top while scrolling: the
                language, save state, undo, redo and publish as one group on the right (the name
                is the h1). Below, the same group is on the breadcrumb's line (PageHeader). */}
                {wideTools ? (
                  <div
                    ref={setToolbar}
                    className="@container sticky top-0 z-10 -mx-2 flex flex-wrap items-center gap-x-3 gap-y-2 bg-ground px-2 py-1"
                    data-testid="designer-toolbar"
                  >
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                      {tools}
                    </div>
                  </div>
                ) : null}
                {!canEdit ? (
                  <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900">
                    {t('designer.readOnly')}
                  </p>
                ) : null}
                <p role="status" aria-live="polite" className="sr-only">
                  {message}
                </p>
                {editors.length || notice ? (
                  <div
                    className="flex flex-wrap items-center gap-2 text-sm text-slate-700"
                    data-testid="presence"
                  >
                    {editors.length ? (
                      <>
                        <span>{t('designer.collab.others')}</span>
                        {editors.map((e) => (
                          <span
                            key={e.userId}
                            className="flex items-center gap-1 rounded-full bg-sky-50 py-0.5 pl-0.5 pr-2"
                          >
                            <span
                              aria-hidden
                              className="rounded-full bg-sky-800 px-1.5 text-[10px] font-semibold text-on-fill"
                            >
                              {initials(e.name)}
                            </span>
                            {e.name}
                            {e.itemId ? (
                              <span className="text-xs text-slate-600">
                                {t('designer.collab.on', { id: e.itemId })}
                              </span>
                            ) : null}
                          </span>
                        ))}
                      </>
                    ) : null}
                    {notice ? <span className="text-xs text-slate-600">{notice}</span> : null}
                  </div>
                ) : null}

                <Tabs.Root
                  value={top}
                  onValueChange={(v) => go(v as Top)}
                  className="flex flex-col gap-4"
                >
                  {/* One row: Design / Settings, the open one's topics (moved in from below,
                  the ones that do not fit in "More") and the link to the distribution. */}
                  <div
                    className="flex min-w-0 flex-wrap items-center gap-x-2 border-b border-slate-200"
                    data-testid="designer-tabs-row"
                  >
                    <Tabs.List
                      aria-label={t('designer.top.label')}
                      className="flex flex-none gap-1 self-end"
                    >
                      {TOPS.map((x) => (
                        <Tabs.Trigger
                          key={x}
                          value={x}
                          className={`${tabCls} whitespace-nowrap max-sm:px-2`}
                        >
                          {t(`designer.top.${x}`)}
                        </Tabs.Trigger>
                      ))}
                    </Tabs.List>
                    <span aria-hidden="true" className="h-5 w-px flex-none bg-slate-300" />
                    {/* No min-w-0: the topics' row asks for room for the open one and "More"
                    (minFit), and when that is not left beside Design / Settings it wraps to a
                    line of its own instead of cutting the open topic. */}
                    <div ref={setSubSlot} className="flex flex-1 py-1" />
                  </div>
                  <Tabs.Content value="design">
                    <Tabs.Root value={tab} onValueChange={setTab} className="flex flex-col gap-4">
                      {subSlot
                        ? createPortal(
                            <OverflowTabList
                              sub
                              minFit
                              trailing={toDistribution}
                              label={t('designer.designSections')}
                              value={tab}
                              onSelect={setTab}
                              items={[
                                { value: 'design', label: t('designer.tab.form') },
                                {
                                  value: 'routing',
                                  label: t('designer.tab.routing'),
                                  // Under "More", the count goes with the name.
                                  menuLabel: errorCount
                                    ? `${t('designer.tab.routing')} (${errorCount})`
                                    : undefined,
                                  badge: errorCount ? (
                                    <span className="ml-1.5 rounded bg-red-100 px-1.5 text-xs text-red-ink-900">
                                      {errorCount}
                                    </span>
                                  ) : null,
                                },
                                { value: 'preview', label: t('designer.tab.preview') },
                                { value: 'scenarios', label: t('designer.tab.scenarios') },
                                { value: 'versions', label: t('designer.tab.versions') },
                              ]}
                            />,
                            subSlot,
                          )
                        : null}

                      <Tabs.Content
                        value="design"
                        className={`grid gap-4 max-sm:gap-3 ${outlineGrid[outlineLayout]}`}
                      >
                        {/* Pinned, the outline is a column under the header and the toolbar,
                        which keep the page's whole width (the breadcrumb and the name read in
                        full); folded, it is the rail along the side panel. On a tablet it is a
                        docked column; on a phone a button that opens it over the page. */}
                        <OutlinePane
                          layout={outlineLayout}
                          drawer={outline}
                          label={t('designer.outline.title')}
                          current={
                            selected === SETTINGS_ID
                              ? ''
                              : (() => {
                                  const n = locate(draft, selected)?.node;
                                  return n ? nodeName(n) : '';
                                })()
                          }
                        >
                          <Outline
                            titleHidden={outlineLayout === 'sheet'}
                            folded={outlineFolded}
                            onPick={
                              outlineLayout === 'sheet' ? () => outline.setOpen(false) : undefined
                            }
                            draft={draft}
                            selected={selected}
                            onSelect={setSelected}
                            change={d.change}
                            errorsById={errorsById}
                            routing={routing}
                            lang={lang}
                            readOnly={!canEdit}
                            onRename={() => setRenameTick((n) => n + 1)}
                            onEnter={focusEditor}
                            announce={setMessage}
                            others={others}
                            commentCounts={commentCounts}
                            onInsertFromLibrary={(after, inside) => setLibraryAt({ after, inside })}
                            minAge={project.data?.settings.notice.minAge ?? null}
                            onSaveToLibrary={(id) => {
                              setSelected(id);
                              setSavingToLibrary(true);
                            }}
                          />
                        </OutlinePane>
                        <div className="flex min-w-0 flex-col gap-4">
                          <section
                            ref={editorRef}
                            tabIndex={-1}
                            aria-label={t('designer.editor')}
                            className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm focus:outline-none max-sm:p-3"
                          >
                            {sameItem?.length ? (
                              <p
                                className="mb-3 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-ink-950"
                                data-testid="same-item"
                              >
                                {t('designer.collab.sameItem', {
                                  who: sameItem.join(', '),
                                })}
                              </p>
                            ) : null}
                            <EditorHeader
                              draft={draft}
                              selected={selected}
                              onGo={setSelected}
                              comments={
                                <button
                                  type="button"
                                  className={`${smallBtn} shrink-0 whitespace-nowrap px-2`}
                                  aria-haspopup="dialog"
                                  title={commentsLabel}
                                  onClick={() => setCommentsOpen(true)}
                                  data-testid="comments-open"
                                >
                                  {/* Compact, so the item's name keeps the room: 💬 and the count. */}
                                  <span aria-hidden="true">💬 {openOnItem}</span>
                                  <span className="sr-only">{commentsLabel}</span>
                                </button>
                              }
                              onSave={
                                canEdit &&
                                selected !== SETTINGS_ID &&
                                !draft.sections.some((x) => x.id === selected)
                                  ? () => setSavingToLibrary(true)
                                  : undefined
                              }
                            />
                            <ItemProblems
                              diagnostics={d.diagnostics.filter((x) => x.itemId === selected)}
                            />
                            <fieldset disabled={!canEdit} className="min-w-0">
                              {selected === SETTINGS_ID ? (
                                <p className="text-sm text-slate-600">
                                  {/* "Add a section" only while there is nothing to pick. */}
                                  {draft.sections.length === 0
                                    ? t('designer.emptyEditor')
                                    : t('designer.pickItem')}
                                </p>
                              ) : (
                                <ItemEditor
                                  key={selected}
                                  draft={draft}
                                  id={selected}
                                  lang={lang}
                                  variables={variables}
                                  change={d.change}
                                  focusNameSignal={renameTick}
                                  select={setSelected}
                                />
                              )}
                            </fieldset>
                          </section>
                          {commentsOpen ? (
                            <Drawer
                              title={
                                selected === SETTINGS_ID
                                  ? t('designer.comments.general')
                                  : t('designer.comments.onItem', { id: selected })
                              }
                              onClose={() => setCommentsOpen(false)}
                            >
                              <CommentsPanel
                                bare
                                projectId={projectId}
                                qid={qid}
                                itemId={selected === SETTINGS_ID ? null : selected}
                                canWrite={canComment}
                                onGoTo={(id) => {
                                  setCommentsOpen(false);
                                  if (id) setSelected(id);
                                  else go('settings', 'general');
                                }}
                              />
                            </Drawer>
                          ) : null}
                        </div>
                      </Tabs.Content>

                      <Tabs.Content value="routing" className="flex flex-col gap-3">
                        <LogicCheck
                          diagnostics={d.diagnostics}
                          highlight={highlight}
                          onHighlight={setHighlight}
                          onGoTo={(id) => {
                            setSelected(id);
                            setTab('design');
                            requestAnimationFrame(focusEditor);
                          }}
                        />
                        {routing ? (
                          <RoutingMap
                            draft={draft}
                            routing={routing}
                            lang={lang}
                            problems={highlight ? problemsById : null}
                            onOpen={(id) => {
                              setSelected(id);
                              setTab('design');
                              requestAnimationFrame(focusEditor);
                            }}
                          />
                        ) : (
                          <Card>{t('designer.routing.unavailable')}</Card>
                        )}
                      </Tabs.Content>

                      <Tabs.Content value="preview">
                        <DraftPreview
                          d={d}
                          projectId={projectId}
                          qid={qid}
                          mode={has(MODES, search.mode) ? search.mode : undefined}
                        />
                      </Tabs.Content>

                      <Tabs.Content value="scenarios">
                        <ScenariosTab d={d} projectId={projectId} qid={qid} />
                      </Tabs.Content>

                      <Tabs.Content value="versions">
                        <VersionsPanel
                          projectId={projectId}
                          qid={qid}
                          canPublish={canPublish}
                          draft={d.questionnaire}
                        />
                      </Tabs.Content>
                    </Tabs.Root>
                  </Tabs.Content>
                  <Tabs.Content value="settings">
                    <Tabs.Root
                      value={settingsPart}
                      onValueChange={(v) => go('settings', v)}
                      className="flex flex-col gap-4"
                    >
                      {subSlot
                        ? createPortal(
                            <OverflowTabList
                              sub
                              minFit
                              trailing={toDistribution}
                              label={t('designer.settingsSections')}
                              value={settingsPart}
                              onSelect={(v) => go('settings', v)}
                              items={SETTINGS_PARTS.map((x) => ({
                                value: x,
                                label:
                                  x === 'modes' ? t('designer.modes') : t(`designer.settings.${x}`),
                              }))}
                            />,
                            subSlot,
                          )
                        : null}
                      <Tabs.Content value={settingsPart}>
                        <Card>
                          <h2 className="sr-only">
                            {settingsPart === 'modes'
                              ? t('designer.modes')
                              : t(`designer.settings.${settingsPart}`)}
                          </h2>
                          <fieldset disabled={!canEdit} className="min-w-0">
                            <SettingsEditor
                              draft={draft}
                              variables={variables}
                              change={d.change}
                              part={settingsPart}
                            />
                          </fieldset>
                        </Card>
                      </Tabs.Content>
                    </Tabs.Root>
                  </Tabs.Content>
                </Tabs.Root>

                {publishing ? (
                  <PublishDialog
                    projectId={projectId}
                    qid={qid}
                    draft={draft}
                    flush={d.flush}
                    onClose={() => setPublishing(false)}
                    onPublished={(v) => {
                      setPublishing(false);
                      setMessage({ key: 'designer.publish.done', vars: { version: v } });
                      setTab('versions');
                    }}
                  />
                ) : null}
                {libraryAt ? (
                  <InsertFromLibraryDialog
                    draft={draft}
                    afterId={libraryAt.after}
                    inside={libraryAt.inside}
                    onClose={() => setLibraryAt(null)}
                    onInsert={(next, newId, msg) => {
                      d.change(next);
                      setSelected(newId);
                      setLibraryAt(null);
                      setMessage(msg);
                      setNotice(msg);
                    }}
                  />
                ) : null}
                {savingToLibrary ? (
                  <SaveToLibraryDialog
                    draft={draft}
                    id={selected}
                    diagnostics={d.diagnostics}
                    onClose={() => setSavingToLibrary(false)}
                    onSaved={(msg) => {
                      setSavingToLibrary(false);
                      setMessage(msg);
                      setNotice(msg);
                    }}
                  />
                ) : null}
                {d.conflict ? (
                  // Closing would leave the draft unsaved with nothing to do about it: no ✕,
                  // one of the two choices (Escape does nothing).
                  <Dialog
                    title={t('designer.conflict.title')}
                    onClose={() => undefined}
                    noClose
                    footer={
                      <>
                        <Button
                          variant="secondary"
                          type="button"
                          onClick={() => void d.reloadTheirs()}
                        >
                          {t('designer.conflict.reload')}
                        </Button>
                        <Button type="button" onClick={() => void d.overwriteMine()}>
                          {t('designer.conflict.overwrite')}
                        </Button>
                      </>
                    }
                  >
                    <p className="mb-4 text-sm">
                      {t('designer.conflict.text', {
                        who: d.conflict.updatedBy ?? t('designer.conflict.someone'),
                        when: timeOnly(d.conflict.updatedAt),
                      })}
                    </p>
                    {d.conflict.items?.length ? (
                      <p className="mb-4 text-sm" data-testid="conflict-items">
                        {t('designer.collab.conflictItems', { list: d.conflict.items.join(', ') })}
                      </p>
                    ) : null}
                  </Dialog>
                ) : null}
              </div>
            </FoldHintsContext.Provider>
          </SourceLanguageContext.Provider>
        </EditingLanguageContext.Provider>
      </PipeVariablesContext.Provider>
    </TypeEnvContext.Provider>
  );
}

/**
 * The questionnaire's name, edited in place in the breadcrumb (the page's h1). It grows with the
 * name and is cut short with "…" when the row has no room (shown whole on pointing). On a phone
 * (`compact`) the bar leaves it a few letters, and an input cannot end in "…": there it is text
 * cut with "…", and tapping it turns it into the field (with the bar to itself, `onEditing`)
 * until Enter, Escape or leaving it.
 */
function NameField({
  name,
  onRename,
  compact,
  editing,
  onEditing,
}: {
  name: string;
  onRename(name: string): void;
  compact: boolean;
  editing: boolean;
  onEditing(on: boolean): void;
}) {
  const { t } = useTranslation();
  const shown = name || t('designer.untitled');
  // The name when the editing started: Escape goes back to it.
  const before = useRef(name);
  // Back to text when the bar is no longer a phone's, or the field goes (no right to edit).
  useEffect(() => {
    if (!compact && editing) onEditing(false);
  }, [compact, editing, onEditing]);
  useEffect(() => () => onEditing(false), [onEditing]);
  if (compact && !editing)
    return (
      <button
        type="button"
        className="block max-w-full min-w-0 truncate rounded-md px-1 text-left font-bold focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={t('designer.renameNamed', { name: shown })}
        title={shown}
        onClick={() => {
          before.current = name;
          onEditing(true);
        }}
        data-testid="questionnaire-name"
      >
        {shown}
      </button>
    );
  return (
    <input
      aria-label={t('designer.name')}
      className="field-sizing-content max-w-full min-w-[8ch] truncate rounded-md border border-transparent px-1.5 py-0.5 font-bold text-navy hover:border-slate-300 focus:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      title={name}
      value={name}
      placeholder={t('designer.untitled')}
      size={Math.max(8, shown.length)}
      onChange={(e) => onRename(e.target.value)}
      autoFocus={compact}
      onFocus={compact ? (e) => e.currentTarget.select() : undefined}
      onBlur={compact ? () => onEditing(false) : undefined}
      onKeyDown={
        compact
          ? (e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                // Escape leaves the name as it was.
                if (e.key === 'Escape' && name !== before.current) onRename(before.current);
                e.currentTarget.blur();
              }
            }
          : undefined
      }
    />
  );
}

/**
 * The editor's title row: what is selected (icon, kind and name), with arrows at each end to
 * step to the previous or next row of the outline, and the item's other actions ("Save to library…") behind "⋯" on the right.
 */
function EditorHeader({
  draft,
  selected,
  onGo,
  onSave,
  comments,
}: {
  draft: Draft;
  selected: string;
  onGo(id: string): void;
  onSave?: () => void;
  /** The button that opens the item's comments. */
  comments?: ReactNode;
}) {
  const { t } = useTranslation();
  const order = flatten(draft).map((r) => r.node.id);
  const i = order.indexOf(selected);
  const prev = i > 0 ? order[i - 1] : undefined;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1] : undefined;
  const node = selected === SETTINGS_ID ? null : (locate(draft, selected)?.node ?? null);
  const kind = !node
    ? t('designer.settings.title')
    : isSection(node)
      ? t('designer.kind.section')
      : node.kind === 'question'
        ? t(`designer.type.${node.type}`)
        : t(`designer.kind.${node.kind}`);
  const nameOf = (id: string | undefined) => {
    if (!id) return '';
    if (id === SETTINGS_ID) return t('designer.settings.title');
    const n = locate(draft, id)?.node;
    return n ? nodeName(n) : id;
  };
  const arrow =
    'flex size-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-slate-400 hover:bg-slate-50 disabled:opacity-30 pointer-coarse:size-11';
  return (
    <div className="@container -mx-1 mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-slate-200 pb-3">
      <button
        type="button"
        className={arrow}
        disabled={!prev}
        aria-label={t('designer.prevItem', { name: nameOf(prev) })}
        title={t('designer.prevItem', { name: nameOf(prev) })}
        onClick={() => prev && onGo(prev)}
        data-testid="editor-prev"
      >
        <span aria-hidden>‹</span>
      </button>
      {/* The type and the code read whole. In a narrow editor (a phone, under 28rem) they take
          a line of their own under the arrows and buttons; short of room there too, the code
          goes under the type. The type is never cut (it wraps between words); only a very long
          code is cut short with "…", whole in its title. */}
      <h2 className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-2 text-lg font-semibold @md:order-none @md:flex-1">
        <span className="flex min-w-0 max-w-full items-center gap-2">
          {node ? (
            <KindIcon k={iconKeyOf(node)} className="size-5 flex-none text-indigo-ink-700" />
          ) : null}
          <span className="min-w-0 break-words">{kind}</span>
        </span>
        {node ? (
          <span
            className="min-w-0 max-w-full truncate font-mono text-base font-normal text-slate-500"
            title={nodeName(node)}
          >
            {nodeName(node)}
          </span>
        ) : null}
      </h2>
      {/* Narrow: "‹" on the left, the item's buttons and "›" on the right. */}
      <span aria-hidden className="flex-1 @md:hidden" />
      {comments}
      {/* The item's less used actions behind "⋯", so its type and code read in full. */}
      {onSave && node ? (
        <MoreMenu
          label={t('designer.itemMore', { id: nodeName(node) })}
          className="h-8 shrink-0"
          entries={[
            {
              type: 'item',
              id: 'save-library',
              label: t('designer.outline.menuSaveLibrary'),
              onSelect: onSave,
            },
          ]}
        />
      ) : null}
      <button
        type="button"
        className={arrow}
        disabled={!next}
        aria-label={t('designer.nextItem', { name: nameOf(next) })}
        title={t('designer.nextItem', { name: nameOf(next) })}
        onClick={() => next && onGo(next)}
        data-testid="editor-next"
      >
        <span aria-hidden>›</span>
      </button>
    </div>
  );
}

/**
 * The checks' errors and warnings for the selected item, above its fields, so a warning such as a
 * text variable that may come blank is seen where it is fixed. Not a live region: it changes as
 * one types.
 */
function ItemProblems({ diagnostics }: { diagnostics: DraftApi['diagnostics'] }) {
  const { t } = useTranslation();
  if (!diagnostics.length) return null;
  const errors = diagnostics.some((x) => x.severity === 'error');
  return (
    <section
      aria-label={t('designer.itemProblems')}
      data-testid="item-problems"
      className={`mb-4 rounded-lg border px-3 py-2 text-sm ${
        errors ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'
      }`}
    >
      <h3 className="mb-1 font-semibold text-slate-800">{t('designer.itemProblems')}</h3>
      <ul className="flex flex-col gap-0.5">
        {diagnostics.map((x, i) => (
          <li
            key={i}
            className={x.severity === 'error' ? 'text-red-ink-800' : 'text-amber-ink-900'}
          >
            <span aria-hidden>{x.severity === 'error' ? '✕ ' : '! '}</span>
            <span className="sr-only">
              {t(x.severity === 'error' ? 'designer.problemError' : 'designer.problemWarning')}
            </span>
            {localiseDiagnostic(t, x)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * "Check the logic": runs the questionnaire's checks and answers in a floating bubble, either
 * that all is well or with the problems, a link to each item and a switch that marks the items
 * with problems on the routing map.
 */
function LogicCheck({
  diagnostics,
  highlight,
  onHighlight,
  onGoTo,
}: {
  diagnostics: DraftApi['diagnostics'];
  highlight: boolean;
  onHighlight(on: boolean): void;
  onGoTo(id: string): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const errors = diagnostics.filter((x) => x.severity === 'error').length;
  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="relative flex flex-wrap items-center gap-3">
      <Button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {t('designer.routing.check')}
      </Button>
      {highlight ? (
        <button type="button" className={smallBtn} onClick={() => onHighlight(false)}>
          {t('designer.routing.unhighlight')}
        </button>
      ) : null}
      {open ? (
        <div
          ref={ref}
          tabIndex={-1}
          role="dialog"
          aria-label={t('designer.routing.checkTitle')}
          className={`absolute left-0 top-full z-30 mt-2 w-[min(32rem,calc(100vw-2rem))] rounded-xl border bg-white p-4 shadow-xl focus:outline-none ${
            diagnostics.length
              ? errors
                ? 'border-red-200'
                : 'border-amber-200'
              : 'border-emerald-200'
          }`}
          data-testid="logic-check"
        >
          <span
            aria-hidden
            className="absolute -top-1.5 left-6 size-3 rotate-45 border-l border-t border-inherit bg-white"
          />
          {diagnostics.length === 0 ? (
            <p className="flex items-center gap-2 font-medium text-emerald-ink-800">
              <span aria-hidden>✓</span> {t('designer.routing.allGood')}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <DiagnosticsPanel diagnostics={diagnostics} />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="touch-link text-sm font-medium text-indigo-ink-700 underline"
                  onClick={() => {
                    onHighlight(true);
                    setOpen(false);
                  }}
                >
                  {t('designer.routing.highlight')}
                </button>
              </div>
              <ul tabIndex={0} className="flex max-h-48 flex-col gap-1 overflow-auto text-sm">
                {diagnostics
                  .flatMap((x) => (x.itemId ? [{ ...x, itemId: x.itemId }] : []))
                  .map((x, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        className="touch-link text-left text-indigo-ink-700 underline"
                        onClick={() => onGoTo(x.itemId)}
                      >
                        {t('designer.goTo', { id: x.itemId })}
                      </button>{' '}
                      <span
                        className={
                          x.severity === 'error' ? 'text-red-ink-800' : 'text-amber-ink-800'
                        }
                      >
                        {localiseDiagnostic(t, x)}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="mt-3 flex justify-end">
            <button type="button" className={smallBtn} onClick={() => setOpen(false)}>
              {t('designer.routing.close')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SaveStatus({ status, dot = false }: { status: DraftApi['status']; dot?: boolean }) {
  const { t } = useTranslation();
  const style =
    status === 'error' || status === 'conflict'
      ? 'text-red-ink-800'
      : status === 'saved'
        ? 'text-emerald-ink-800'
        : 'text-slate-600';
  const icon =
    status === 'saved' ? '✓' : status === 'saving' ? '…' : status === 'dirty' ? '●' : '⚠';
  const text = t(`designer.status.${status}`);
  // In the phone's bar: a sign in the state's colour and shape, named by the words: a filled
  // amber dot while not saved yet, a grey ring while saving, a red "!" on an error or conflict
  // (not by colour alone).
  if (dot) {
    const failed = status === 'error' || status === 'conflict';
    return (
      <span
        role="img"
        aria-label={text}
        className="grid h-10 w-4 flex-none place-items-center"
        data-testid="save-status"
        data-status={status}
        title={text}
      >
        <span
          aria-hidden="true"
          className={
            failed
              ? 'grid h-4 w-4 place-items-center rounded-full bg-red-600 text-[11px] leading-none font-bold text-on-fill ring-2 ring-white/70'
              : status === 'saving'
                ? 'block h-2.5 w-2.5 rounded-full border-2 border-slate-300'
                : 'block h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white/70'
          }
        >
          {failed ? '!' : null}
        </span>
      </span>
    );
  }
  // In words when the toolbar has room; in a narrow one, a sign that keeps the words as its
  // name (read by screen readers, shown on pointing).
  return (
    <span
      className={`text-sm ${style}`}
      data-testid="save-status"
      data-status={status}
      title={text}
    >
      <span aria-hidden="true" className="inline-block w-4 text-center font-bold @2xl:hidden">
        {icon}
      </span>
      <span className="sr-only @2xl:not-sr-only">{text}</span>
    </span>
  );
}

/** Undo or redo in the phone's «⋯»: the arrow and its name; the panel stays open after it. */
function MenuUndo({
  sign,
  label,
  disabled,
  onClick,
}: {
  sign: string;
  label: string;
  disabled: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={`${smallBtn} flex min-h-11 items-center gap-2 text-left`}
      disabled={disabled}
      onClick={(e) => {
        const b = e.currentTarget;
        onClick();
        // Nothing left to undo (or redo): the button turns disabled and would drop the focus
        // out of the panel (where Escape closes it). The next control in it, or «⋯», takes it.
        requestAnimationFrame(() => {
          if (!b.disabled) return;
          const panel = b.parentElement;
          const next =
            panel?.querySelector<HTMLElement>('button:not(:disabled), select') ??
            (panel?.id
              ? document.querySelector<HTMLElement>(`[aria-controls="${panel.id}"]`)
              : null);
          next?.focus();
        });
      }}
      data-keep-open=""
    >
      <span aria-hidden="true" className="w-4 text-base">
        {sign}
      </span>
      {label}
    </button>
  );
}

function compiledOf(q: DraftApi['questionnaire']): CompiledQuestionnaire | null {
  if (!q) return null;
  try {
    return compile(q);
  } catch {
    return null;
  }
}

/** The slice 3 test mode on the current draft; it restarts only when asked, not on every edit. */
function DraftPreview({
  d,
  projectId,
  qid,
  mode,
}: {
  d: DraftApi;
  projectId: string;
  qid: string;
  /** The mode to start the test in (`?mode=`, from the project setup's test step). */
  mode?: Mode;
}) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<Draft>(() => must(d.draft, 'a loaded draft to test'));
  const p = usePreview({ kind: 'draft', questionnaire: snapshot, name: d.name }, mode);
  const scenarios = useApiScenarios(projectId, qid);
  const changed = snapshot !== d.draft;
  return (
    <div className="flex flex-col gap-4">
      {changed ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900">
          {t('designer.preview.changed')}
          <button
            type="button"
            className={smallBtn}
            onClick={() => {
              const current = must(d.draft, 'a loaded draft to test');
              setSnapshot(current);
              p.setSource({ kind: 'draft', questionnaire: current, name: d.name });
            }}
          >
            {t('designer.preview.reload')}
          </button>
        </div>
      ) : null}
      {!p.loaded.compiled ? (
        <Card>
          <p className="mb-2 text-sm">{t('designer.preview.fixFirst')}</p>
          <DiagnosticsPanel diagnostics={p.loaded.diagnostics} />
        </Card>
      ) : (
        <PreviewWorkbench p={p} scenarios={scenarios} />
      )}
    </div>
  );
}

function ScenariosTab({ d, projectId, qid }: { d: DraftApi; projectId: string; qid: string }) {
  const { t } = useTranslation();
  const scenarios = useApiScenarios(projectId, qid);
  const compiled = useMemo(() => compiledOf(d.questionnaire), [d.questionnaire]);
  return (
    <Card>
      {compiled ? (
        <ScenariosPanel store={scenarios} compiled={compiled} help={t('designer.scenariosHelp')} />
      ) : (
        <p className="text-sm">{t('designer.preview.fixFirst')}</p>
      )}
    </Card>
  );
}

function VersionsPanel({
  projectId,
  qid,
  canPublish,
  draft,
}: {
  projectId: string;
  qid: string;
  canPublish: boolean;
  draft: DraftApi['questionnaire'];
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const versions = useVersions(projectId, qid);
  const retire = useRetire(projectId, qid);
  const [viewing, setViewing] = useState<number | null>(null);
  const full = useQuery({
    queryKey: ['version', qid, viewing],
    queryFn: () =>
      api<{ definition: unknown }>(
        `/projects/${projectId}/questionnaires/${qid}/versions/${viewing}`,
      ),
    enabled: viewing !== null,
  });
  useEffect(() => {
    if (viewing !== null && full.data) {
      download(`questionnaire-v${viewing}.json`, full.data.definition);
      setViewing(null);
    }
  }, [full.data, viewing]);

  if (!versions.data?.length) return <Card>{t('designer.versions.none')}</Card>;
  return (
    <Card>
      {/* A table from 600 px; on a phone one card per version (its status beside it, the
      date and the data mapping under it, download and retire behind its «⋯»). */}
      <h2 className="mb-2 font-semibold">{t('designer.versions.title')}</h2>
      <DataTable
        label={t('designer.versions.title')}
        className=""
        data-testid="versions"
        rows={versions.data}
        rowKey={(v) => String(v.version)}
        rowLabel={(v) => `v${v.version}`}
        rowProps={(v) => ({ 'data-version': v.version })}
        columns={[
          {
            id: 'version',
            header: t('designer.versions.version'),
            sticky: 'start',
            className: 'font-mono',
            cell: (v) => `v${v.version}`,
          },
          {
            id: 'status',
            header: t('designer.versions.status'),
            card: 'status',
            cell: (v) => t(`designer.versions.${v.status}`),
          },
          {
            id: 'published',
            header: t('designer.versions.publishedAt'),
            maxWidth: '22rem',
            cell: (v) => `${dateTime(v.publishedAt)}${v.publishedBy ? ` · ${v.publishedBy}` : ''}`,
          },
          {
            id: 'mapping',
            header: t('designer.versions.mapping'),
            cell: (v) => (v.hasMapping ? t('designer.versions.yes') : '—'),
          },
        ]}
        // The card's body: each label and its value on one line, so the date is never cut
        // beside the long "data mapping" label.
        card={(v) => (
          <dl className="grid gap-y-0.5">
            <div>
              <dt className="inline text-slate-600">{t('designer.versions.publishedAt')}: </dt>
              <dd className="inline">
                {dateTime(v.publishedAt)}
                {v.publishedBy ? ` · ${v.publishedBy}` : ''}
              </dd>
            </div>
            <div>
              <dt className="inline text-slate-600">{t('designer.versions.mapping')}: </dt>
              <dd className="inline">{v.hasMapping ? t('designer.versions.yes') : '—'}</dd>
            </div>
          </dl>
        )}
        moreLabel={(v) => t('designer.versions.actions', { version: v.version })}
        moreActions={(v) => [
          {
            type: 'item',
            id: 'download',
            label: t('designer.versions.download'),
            onSelect: () => setViewing(v.version),
          },
          ...(canPublish && v.status === 'published'
            ? [
                {
                  type: 'item' as const,
                  id: 'retire',
                  label: t('designer.versions.retire'),
                  onSelect: async () => {
                    if (
                      await confirm({
                        message: t('designer.versions.confirmRetire', { version: v.version }),
                        danger: true,
                      })
                    )
                      retire.mutate(v.version);
                  },
                },
              ]
            : []),
        ]}
      />
      <div className="mt-6 border-t border-slate-200 pt-4">
        <ComparePanel projectId={projectId} qid={qid} versions={versions.data} draft={draft} />
      </div>
    </Card>
  );
}
