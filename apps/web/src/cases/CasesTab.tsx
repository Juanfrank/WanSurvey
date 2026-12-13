import './sampling-i18n.js';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { ConditionBuilder } from '../designer/ConditionBuilder.js';
import { useCan } from '../ui/useCan.js';
import { caseVariables } from '../designer/vars.js';
import { Button, DataTable, Drawer } from '../routes/ui.js';
import { smallBtn } from '../ui/fields.js';
import { ShowMoreButton } from '../routes/ShowMore.js';
import { CaseMap } from './CaseMap.js';
import { ReturnedToMe } from '../review/ReturnedToMe.js';
import { StartInterviewDialog, type StartTarget } from './CaseInterviews.js';
import { useMe } from '../routes/AppLayout.js';
import { qs, STATUSES, useAssignees, type CaseList, type CaseStatus } from './hooks.js';
import { FieldLabels } from './FieldLabels.js';
import { AssignmentsTab } from './AssignmentsTab.js';
import { DistributeDialog } from './DistributeDialog.js';
import { useQuestionnaireScope } from './scope.js';
import { useGoals, useProject, useSaveMutation } from '../queries.js';
import { Link } from '@tanstack/react-router';
import { useDeviceCases, useOnline } from '../device/status.js';
import { BulkAssign } from './list/BulkAssign.js';
import { CaseDrawer } from './list/CaseDrawer.js';
import { CaseFilters } from './list/CaseFilters.js';
import { CaseKpis } from './list/CaseKpis.js';
import { RowAction } from './list/RowAction.js';
import { caseColumns } from './list/columns.js';
import {
  caseKpis,
  MAX_FIELD_COLUMNS,
  MASK,
  myGoal,
  SHOW_LATER,
  startable,
  type Quick,
} from './list/helpers.js';

// The list's helpers are also read from here (the tests, the dashboards).
export { assignedAge, caseKpis, myGoal } from './list/helpers.js';
export { StatusBadge } from './list/cells.js';

/**
 * The project's cases: filters, a selectable table, bulk assignment and the case drawer.
 * Interviewers and clerks get the same view limited (by the API) to their own cases.
 */
export function CasesTab({
  projectId,
  scoped,
  onImport,
}: {
  projectId: string;
  scoped?: boolean;
  /** Opens where a sample is loaded (the sampling selector), for who may load one. */
  onImport?(): void;
}) {
  const { t } = useTranslation();
  const canAssign = useCan('cases.assign', projectId);
  const canReadAll = useCan('cases.read_all', projectId);
  const canConductHere = useCan('interviews.conduct', projectId);
  const canEditCases = useCan('cases.edit', projectId);
  // Interviewers and clerks: their own work list, what to do first at the top.
  const mine = !canReadAll;
  const canOwnMetrics = useCan('metrics.own', projectId);
  const me = useMe();
  // Face-to-face work: an interviewer's cases are worked from this device once downloaded, so
  // the list says which are here and which need a connection (all cases looked alike).
  const project = useProject(projectId, { enabled: mine && canConductHere });
  const modes = project.data?.modesEnabled;
  const capi = mine && canConductHere && !!modes && (!modes.length || modes.includes('CAPI'));
  const device = useDeviceCases(projectId, capi);
  const online = useOnline();
  const [status, setStatus] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [team, setTeam] = useState('');
  const [quick, setQuick] = useState<'' | Quick>('');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState<string | undefined>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The case an interview is being started on: the screen's, not the row's, so the dialog
  // stays open when the row turns from table to card (R5).
  const [starting, setStarting] = useState<StartTarget | null>(null);
  const [cols, setCols] = useState<string[] | null>(null);
  // The open case is in the address (?case=), so a link to it can be shared. Replaced like the
  // project's tabs, which are not read back from the address on Back. Also shown outside the
  // project's route (the tests), so read from whichever route is open.
  const navigate = useNavigate();
  const asked = useSearch({ strict: false }).case;
  const open = typeof asked === 'string' ? asked : null;
  const setOpen = useCallback(
    (id: string | null) =>
      void navigate({
        to: '.',
        search: (s: Record<string, unknown>) => ({ ...s, case: id ?? undefined }),
        replace: true,
      }),
    [navigate],
  );
  const [message, setMessage] = useNote();
  const [view, setView] = useState<'list' | 'map'>('list');
  // The cases being shared out at random: the selected ones, or [] for every free case.
  const [distributing, setDistributing] = useState<string[] | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [labelsOpen, setLabelsOpen] = useState(false);
  const questionnaire = useQuestionnaireScope();
  const openCase = setOpen;
  // Blocks of 20 from the server, added under the list by "Show 20 more".
  const limit = 20;

  useEffect(() => {
    const id = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => {
    setSelected(new Set());
  }, [status, assignedTo, team, quick, term, filter]);

  // A new filter starts again from the first block (it is another query).
  const list = useInfiniteQuery({
    queryKey: ['cases', projectId, questionnaire, status, assignedTo, team, quick, term, filter],
    queryFn: ({ pageParam: page }) =>
      api<CaseList>(
        `/projects/${projectId}/cases?${qs({ questionnaireId: questionnaire, status, assignedTo, team, quick, q: term, filter, page, limit, sort: mine ? 'todo' : undefined })}`,
      ),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (all.length * limit < last.total ? all.length + 1 : undefined),
    placeholderData: (prev) => prev,
  });
  const people = useAssignees(projectId, canAssign);
  // The organisation's teams of the people who work cases here, for the team filter.
  const teams = useMemo(() => {
    const byId = new Map<string, string>();
    for (const p of people.data ?? []) for (const tm of p.teams ?? []) byId.set(tm.id, tm.name);
    return [...byId]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [people.data]);
  // An interviewer's goal in force: completes so far against the target (weekly first).
  const goals = useGoals(projectId, { enabled: mine && canOwnMetrics });
  const goal = myGoal(goals.data ?? [], me.data?.user.id);
  // The blocks loaded so far as one list: the figures of the first, the rows of all (a case
  // that moved between two blocks while they loaded shows once).
  const data = useMemo<CaseList | undefined>(() => {
    const pages = list.data?.pages;
    const first = pages?.[0];
    if (!pages || !first) return undefined;
    const seen = new Set<string>();
    const rows = pages
      .flatMap((p) => p.rows)
      .filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
    return { ...first, rows };
  }, [list.data]);
  const fields = useMemo(() => data?.fields ?? [], [data]);
  const shownNames = cols ?? fields.slice(0, MAX_FIELD_COLUMNS).map((f) => f.name);
  const shownFields = fields.filter((f) => shownNames.includes(f.name));
  const variables = useMemo(() => caseVariables(fields), [fields]);
  const pool = data?.assignmentMode === 'pool';

  const assign = useSaveMutation({
    mutationFn: (body: object) =>
      api<{ changed: number; skipped: number }>(`/projects/${projectId}/cases/assign`, {
        method: 'POST',
        body,
      }),
    onSuccess: async (r) => {
      setMessage({
        parts: [
          { key: 'cases.list.assigned', vars: { count: r.changed } },
          r.skipped ? { key: 'cases.list.skipped', vars: { count: r.skipped } } : null,
        ],
      });
      setSelected(new Set());
    },
    invalidate: [
      ['cases', projectId],
      ['assignees', projectId],
    ],
    setNote: setMessage,
  });
  // The given cases (or, with none, every free one) go out by the questionnaire's rules.
  const byRules = useSaveMutation({
    mutationFn: (caseIds: string[]) =>
      api<{ assigned: number }>(`/projects/${projectId}/assignments/apply`, {
        method: 'POST',
        body: {
          ...(caseIds.length ? { caseIds } : {}),
          ...(questionnaire ? { questionnaireId: questionnaire } : {}),
        },
      }),
    onSuccess: async (r) => {
      setMessage({ key: 'cases.rules.applied', vars: { count: r.assigned } });
      setSelected(new Set());
    },
    invalidate: [
      ['cases', projectId],
      ['assignees', projectId],
      ['rules', projectId],
    ],
    setNote: setMessage,
  });
  const counts = data?.counts ?? {};
  const kpis = caseKpis(data, mine, pool);
  // Interviewers: only the states their cards stand for (free pool cases when they are offered).
  const totalOf: readonly CaseStatus[] = mine
    ? pool
      ? ['fresh', 'assigned', 'in_progress', 'finalised']
      : ['assigned', 'in_progress', 'finalised']
    : STATUSES;
  const kpiTotal = totalOf.reduce((a, s) => a + (counts[s] ?? 0), 0);

  const rows = data?.rows ?? [];
  // The personal fields this person sees as «hidden» (masked for their role, so in every row).
  const hiddenFields = new Set(
    shownFields.filter((f) => rows.some((r) => r.sample[f.name] === MASK)).map((f) => f.name),
  );
  const columns = caseColumns({ t, canReadAll, shownFields, hiddenFields, setOpen, device });
  // "Show 20 more (11 left)" under the list, loading the next block.
  const left = Math.max(0, (data?.total ?? 0) - rows.length);
  const more = {
    shown: rows.length,
    total: data?.total ?? 0,
    step: limit,
    // Not while the previous filter's list stands in for the new one.
    left: list.hasNextPage && !list.isPlaceholderData ? left : 0,
    more: () => {
      // Without cancelling a refetch of the blocks shown (after an assignment, say).
      if (!list.isFetchingNextPage) void list.fetchNextPage({ cancelRefetch: false });
    },
    reset: () => undefined,
  };

  const viewSwitch = (
    <div role="group" aria-label={t('cases.map.view')} className="flex gap-1 text-sm">
      {(['list', 'map'] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          className={`${smallBtn} aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50`}
          onClick={() => setView(v)}
        >
          {t(`cases.map.${v}`)}
        </button>
      ))}
    </div>
  );
  if (view === 'map')
    return (
      <div className="flex flex-col gap-4">
        {viewSwitch}
        <CaseMap projectId={projectId} onOpen={openCase} />
        {open ? (
          <CaseDrawer
            projectId={projectId}
            caseId={open}
            fields={fields}
            onClose={() => setOpen(null)}
          />
        ) : null}
      </div>
    );

  return (
    <div className="flex flex-col gap-4">
      {canConductHere ? <ReturnedToMe projectId={projectId} /> : null}
      {/* Without a connection the list cannot load: say so, and where the downloaded cases are
          (it used to stay at «…» and «0 cases» with no word on why). */}
      {!online && !data && canConductHere ? (
        <p
          role="status"
          data-testid="cases-offline"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
        >
          <span>
            {device?.size
              ? t('cases.list.offlineWithCases', { count: device.size })
              : t('cases.list.offline')}
          </span>
          <Link
            to="/projects/$projectId/device"
            params={{ projectId }}
            className="touch-link font-semibold text-indigo-ink-700 underline"
          >
            {t('cases.list.openDevice')}
          </Link>
        </p>
      ) : capi && device && online ? (
        <p className="text-sm text-slate-700" data-testid="cases-device-line">
          {t('cases.list.deviceLine', { count: device.size })}{' '}
          <Link
            to="/projects/$projectId/device"
            params={{ projectId }}
            className="touch-link font-medium text-indigo-ink-700 underline"
          >
            {t('cases.list.openDevice')}
          </Link>
        </p>
      ) : null}
      {SHOW_LATER ? viewSwitch : null}
      <CaseKpis
        projectId={projectId}
        kpis={kpis}
        total={kpiTotal}
        loaded={!!data}
        mine={mine}
        showScope={!!questionnaire && !!scoped}
        canConductHere={canConductHere}
        goal={goal}
        status={status}
        setStatus={setStatus}
      />
      <CaseFilters
        data={data}
        people={people.data}
        teams={teams}
        fields={fields}
        shownNames={shownNames}
        setCols={setCols}
        canReadAll={canReadAll}
        canAssign={canAssign}
        canEditCases={canEditCases}
        pool={pool}
        search={search}
        setSearch={setSearch}
        status={status}
        setStatus={setStatus}
        assignedTo={assignedTo}
        setAssignedTo={setAssignedTo}
        team={team}
        setTeam={setTeam}
        quick={quick}
        setQuick={setQuick}
        byRules={byRules}
        setLabelsOpen={setLabelsOpen}
        setRulesOpen={setRulesOpen}
        setDistributing={setDistributing}
      />
      {SHOW_LATER && canReadAll && fields.length ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">{t('cases.list.filter')}</summary>
          <div className="mt-2">
            <ConditionBuilder
              label={t('cases.list.filter')}
              hint={t('cases.list.filterHelp')}
              value={filter}
              variables={variables}
              onChange={setFilter}
            />
          </div>
        </details>
      ) : null}

      {labelsOpen ? (
        <FieldLabels projectId={projectId} fields={fields} onClose={() => setLabelsOpen(false)} />
      ) : null}

      <p role="status" aria-live="polite" className="text-sm text-slate-700 empty:hidden">
        {message}
      </p>

      {distributing ? (
        <DistributeDialog
          projectId={projectId}
          questionnaireId={questionnaire ?? null}
          caseIds={distributing}
          people={people.data ?? []}
          onClose={() => setDistributing(null)}
          onDone={(m) => {
            setDistributing(null);
            setSelected(new Set());
            setMessage(m);
          }}
        />
      ) : null}
      {rulesOpen ? (
        <Drawer
          title={t('cases.list.rules')}
          onClose={() => setRulesOpen(false)}
          wide
          footer={
            <Button type="button" variant="secondary" onClick={() => setRulesOpen(false)}>
              {t('common.close')}
            </Button>
          }
        >
          <AssignmentsTab projectId={projectId} />
        </Drawer>
      ) : null}

      <DataTable
        data-testid="cases-table"
        label={t('cases.list.table')}
        rows={rows}
        rowKey={(r) => r.id}
        rowLabel={(r) => r.externalId}
        rowProps={(r) => ({ 'data-case': r.externalId })}
        columns={columns}
        busy={list.isFetching}
        primaryAction={
          mine && canConductHere
            ? (r) =>
                startable(r, me.data?.user.id) ? (
                  <RowAction
                    projectId={projectId}
                    r={r}
                    onChoose={setStarting}
                    onError={(e) => setMessage({ error: e })}
                  />
                ) : null
            : undefined
        }
        selection={
          canAssign
            ? {
                selected,
                onChange: setSelected,
                label: (r) => t('cases.list.select', { id: r.externalId }),
                allLabel: t('cases.list.selectPage'),
                // Not while the previous list is shown during a reload.
                disabled: list.isPlaceholderData,
              }
            : undefined
        }
        empty={
          data ? (
            data.total === 0 &&
            !status &&
            !assignedTo &&
            !team &&
            !quick &&
            !term &&
            !filter &&
            onImport ? (
              // Nothing yet: where the sample is loaded, one click away.
              <div
                className="flex flex-col items-start gap-2 rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600"
                data-testid="cases-none"
              >
                <p>{t('cases.list.noneImport')}</p>
                <Button type="button" onClick={onImport}>
                  {t('cases.import.title')}
                </Button>
              </div>
            ) : (
              <p className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">
                {data.total === 0 && !status && !assignedTo && !team && !quick && !term && !filter
                  ? t('cases.list.none')
                  : t('cases.list.empty')}
              </p>
            )
          ) : undefined
        }
      />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span data-testid="cases-count">
          {!data
            ? null
            : list.hasNextPage
              ? t('cases.list.shown', { shown: rows.length, count: data.total })
              : t('cases.list.total', { count: data.total })}
        </span>
        <ShowMoreButton more={more} />
      </div>
      {/* Footnotes of the table. */}
      {!canReadAll && pool ? (
        <p className="text-xs text-slate-600">{t('cases.list.poolNote')}</p>
      ) : null}
      {data?.piiMasked ? (
        <p className="text-xs text-slate-600" data-testid="pii-note">
          {data.autoReveal ? t('cases.list.piiAuto') : t('cases.list.piiNote')}
        </p>
      ) : null}
      {/* What to do with the ticked cases, at the bottom while some are ticked. */}
      {canAssign ? (
        <BulkAssign
          projectId={projectId}
          selected={selected}
          setSelected={setSelected}
          people={people.data ?? []}
          assign={assign}
          byRules={byRules}
          setDistributing={setDistributing}
          setMessage={setMessage}
        />
      ) : null}
      {open ? (
        <CaseDrawer
          projectId={projectId}
          caseId={open}
          fields={fields}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {starting ? (
        <StartInterviewDialog
          projectId={projectId}
          target={starting}
          onClose={() => setStarting(null)}
        />
      ) : null}
    </div>
  );
}
