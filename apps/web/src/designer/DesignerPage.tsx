import * as Tabs from '@radix-ui/react-tabs';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { buildModel } from '@wansurvey/logic';
import { MODES } from '@wansurvey/schema';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { useDrawer, useMedia } from '../routes/SideDrawer.js';
import { Badge, Button } from '../routes/ui.js';
import { useFieldwork } from './hooks.js';
import { OverflowTabList, tabCls, type TrailingLink } from '../routes/tabs.js';
import { TypeEnvContext } from './context.js';
import { FoldHintsContext, smallBtn } from '../ui/fields.js';
import { EditingLanguageContext, SourceLanguageContext } from './localized.js';
import { useCan } from '../ui/useCan.js';
import { Outline, SETTINGS_ID } from './Outline.js';
import { focusOutlineRow, outlineGrid, OutlinePane, useOutlineLayout } from './OutlinePane.js';
import { PipeVariablesContext } from './PipeAssist.js';
import { openCounts, useComments } from './CommentsPanel.js';
import { useCollab } from './useCollab.js';
import { SETTINGS_PARTS, type SettingsPart } from './SettingsEditor.js';
import { isSection, locate, type Draft, type TreeNode } from './tree.js';
import { useDraft } from './useDraft.js';
import { useRouting } from './useRouting.js';
import { caseVariables, nodeName, variablesOf, type SampleField } from './vars.js';
import { useNote } from '../i18n-messages.js';
import { useProject } from '../queries.js';
import { DesignerDialogs } from './page/DesignerDialogs.js';
import { DesignerHeader } from './page/DesignerHeader.js';
import { EditorColumn } from './page/EditorColumn.js';
import { PresenceBar } from './page/PresenceBar.js';
import { RoutingTab } from './page/RoutingTab.js';
import { SettingsPanel } from './page/SettingsPanel.js';
import { SaveStatus } from './page/SaveStatus.js';
import { DraftPreview } from './page/DraftPreview.js';
import { ScenariosTab } from './page/ScenariosTab.js';
import { VersionsPanel } from './page/VersionsPanel.js';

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
  const fieldwork = useFieldwork(projectId, qid);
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
  // An item selected while it has no wording yet (just added) keeps its problems to itself
  // until it is left: no red before anything was typed. Publishing checks everything.
  const [quiet, setQuiet] = useState<string | null>(null);
  const decidedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!draft || decidedFor.current === selected) return;
    const at = selected === SETTINGS_ID ? null : locate(draft, selected);
    // The new item may reach the draft a moment after it is selected: decide then.
    if (!at && selected !== SETTINGS_ID) return;
    decidedFor.current = selected;
    setQuiet(at && wordless(at.node) ? selected : null);
  }, [draft, selected]);
  const diagnostics = useMemo(
    () => (quiet ? d.diagnostics.filter((x) => x.itemId !== quiet) : d.diagnostics),
    [d.diagnostics, quiet],
  );
  const errorsById = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of diagnostics)
      if (x.severity === 'error' && x.itemId) m.set(x.itemId, (m.get(x.itemId) ?? 0) + 1);
    return m;
  }, [diagnostics]);
  const errorCount = diagnostics.filter((x) => x.severity === 'error').length;
  const problemsById = useMemo(() => {
    const m = new Map<string, { errors: number; warnings: number }>();
    for (const x of diagnostics) {
      if (!x.itemId) continue;
      const p = m.get(x.itemId) ?? { errors: 0, warnings: 0 };
      if (x.severity === 'error') p.errors++;
      else p.warnings++;
      m.set(x.itemId, p);
    }
    return m;
  }, [diagnostics]);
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
                <DesignerHeader
                  projectId={projectId}
                  projectName={project.data?.name}
                  d={d}
                  canEdit={canEdit}
                  canPublish={canPublish}
                  phoneBar={phoneBar}
                  editingName={editingName}
                  setEditingName={setEditingName}
                  wideTools={wideTools}
                  tools={tools}
                  langTool={langTool}
                  setPublishing={setPublishing}
                />
                {/* In the field: said here, so a change is not taken for a draft no one uses. */}
                {fieldwork.open ? (
                  <p
                    role="status"
                    data-testid="q-infield"
                    className="flex flex-wrap items-center gap-2 text-sm text-slate-700"
                  >
                    <Badge tone="success" dot>
                      {t('designer.inField.badge')}
                    </Badge>
                    <span>{t('designer.inField.text', { version: fieldwork.current })}</span>
                  </p>
                ) : null}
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
                  <PresenceBar editors={editors} notice={notice} />
                ) : null}

                <Tabs.Root
                  value={top}
                  onValueChange={(v) => go(v as Top)}
                  className="flex flex-col gap-4"
                >
                  {/* Two rows: Design / Settings underlined, and under them the open one's
                  topics as pills (the ones that do not fit in "More") with the link to the
                  distribution. Side by side they read as two tabs chosen at once. */}
                  <div className="flex min-w-0 flex-col gap-2" data-testid="designer-tabs-row">
                    <Tabs.List
                      aria-label={t('designer.top.label')}
                      className="flex min-w-0 gap-1 border-b border-slate-200"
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
                    <div ref={setSubSlot} className="flex min-w-0" />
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
                        <EditorColumn
                          d={d}
                          quiet={quiet === selected}
                          draft={draft}
                          selected={selected}
                          setSelected={setSelected}
                          canEdit={canEdit}
                          canComment={canComment}
                          sameItem={sameItem}
                          openOnItem={openOnItem}
                          commentsLabel={commentsLabel}
                          commentsOpen={commentsOpen}
                          setCommentsOpen={setCommentsOpen}
                          setSavingToLibrary={setSavingToLibrary}
                          lang={lang}
                          variables={variables}
                          renameTick={renameTick}
                          editorRef={editorRef}
                          projectId={projectId}
                          qid={qid}
                          onGoSettings={() => go('settings', 'general')}
                        />
                      </Tabs.Content>

                      <Tabs.Content value="routing" className="flex flex-col gap-3">
                        <RoutingTab
                          d={d}
                          draft={draft}
                          routing={routing}
                          lang={lang}
                          highlight={highlight}
                          setHighlight={setHighlight}
                          problemsById={problemsById}
                          onOpen={(id) => {
                            setSelected(id);
                            setTab('design');
                            requestAnimationFrame(focusEditor);
                          }}
                        />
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
                          name={d.name}
                          canPublish={canPublish}
                          canEdit={canEdit}
                          draft={d.questionnaire}
                          onRestore={(definition, version) => {
                            d.change(definition as Draft);
                            setMessage({ key: 'designer.versions.restored', vars: { version } });
                          }}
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
                        <SettingsPanel
                          part={settingsPart}
                          canEdit={canEdit}
                          draft={draft}
                          variables={variables}
                          change={d.change}
                        />
                      </Tabs.Content>
                    </Tabs.Root>
                  </Tabs.Content>
                </Tabs.Root>

                <DesignerDialogs
                  projectId={projectId}
                  qid={qid}
                  d={d}
                  draft={draft}
                  selected={selected}
                  setSelected={setSelected}
                  publishing={publishing}
                  setPublishing={setPublishing}
                  libraryAt={libraryAt}
                  setLibraryAt={setLibraryAt}
                  savingToLibrary={savingToLibrary}
                  setSavingToLibrary={setSavingToLibrary}
                  setMessage={setMessage}
                  setNotice={setNotice}
                  setTab={setTab}
                  onGoSettings={() => go('settings', 'general')}
                />
              </div>
            </FoldHintsContext.Provider>
          </SourceLanguageContext.Provider>
        </EditingLanguageContext.Provider>
      </PipeVariablesContext.Provider>
    </TypeEnvContext.Provider>
  );
}

/** An item none of whose texts or labels says anything yet: one just added. */
function wordless(node: TreeNode): boolean {
  if (isSection(node)) return false;
  let said = false;
  const walk = (v: unknown, key: string | undefined) => {
    if (said || !v || typeof v !== 'object') return;
    if (
      (key === 'text' || key === 'label' || key === 'title') &&
      !Array.isArray(v) &&
      Object.values(v).some((x) => typeof x === 'string' && x.trim() !== '')
    ) {
      said = true;
      return;
    }
    for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? key : k);
  };
  walk(node, undefined);
  return !said;
}
