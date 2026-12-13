import { useQuery, useQueryClient } from '@tanstack/react-query';
import { describeCondition, tryParse } from '@wansurvey/logic';
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type HTMLAttributes,
  type SyntheticEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useQuestionnaireScope, useScoped } from './scope.js';
import { api } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { ConditionBuilder } from '../designer/ConditionBuilder.js';
import { controlCls, FoldedHelp, NumberField, smallBtn, TextField } from '../ui/fields.js';
import { caseVariables } from '../designer/vars.js';
import { Button, Card, DataTable, Drawer, ErrorText, type DataColumn } from '../routes/ui.js';
import { STATUSES, useAssignees, useSampleFields, type Assignee } from './hooks.js';
import { dateTime } from '../format.js';
import { useProject, useSaveMutation } from '../queries.js';
import { usesMode } from '../modes.js';
import { useConfirm } from '../ui/confirm.js';

interface Rule {
  id: string;
  userId: string;
  userName: string;
  name: string | null;
  filter: string | null;
  quota: number | null;
  active: boolean;
  /** Null when the project has too many cases to count them by rule. */
  matching: number | null;
  unassigned: number | null;
  assignedToUser: number | null;
}

/** `onCancel`, which React's types give only to dialogs, to stop a nested dialog's cancel. */
const stopCancel = {
  onCancel: (e: SyntheticEvent) => e.stopPropagation(),
} as HTMLAttributes<HTMLDivElement>;

/** Workload per person, assignment rules, and applying them. */
export function AssignmentsTab({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const people = useAssignees(projectId, true);
  const project = useProject(projectId);
  const fields = useSampleFields(projectId);
  const variables = useMemo(() => caseVariables(fields.data ?? []), [fields.data]);
  const questionnaire = useQuestionnaireScope();
  const scoped = useScoped();
  const rules = useQuery({
    queryKey: ['rules', projectId, questionnaire],
    queryFn: () => api<Rule[]>(scoped(`/projects/${projectId}/assignments`)),
  });
  const [userId, setUserId] = useState('');
  const [name, setName] = useState('');
  const [filter, setFilter] = useState<string | undefined>();
  const [quota, setQuota] = useState<number | undefined>();
  const [preview, setPreview] = useState<{ matching: number; unassigned: number } | null>(null);
  const [error, setError] = useNote();
  const [message, setMessage] = useNote();
  const [moveFrom, setMoveFrom] = useState('');
  const [moveTo, setMoveTo] = useState('');
  const [moved, setMoved] = useNote();
  // The two long forms (move someone's cases, add a rule) wait behind a button each.
  const [moving, setMoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const formId = useId();
  const closeAdding = () => {
    setAdding(false);
    setError(null);
  };

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['rules', projectId] });
    await qc.invalidateQueries({ queryKey: ['assignees', projectId] });
    await qc.invalidateQueries({ queryKey: ['cases', projectId] });
  };

  useEffect(() => {
    setPreview(null);
    if (!filter) return;
    const id = setTimeout(() => {
      api<{ matching: number; unassigned: number }>(`/projects/${projectId}/assignments/preview`, {
        method: 'POST',
        body: { filter, ...(questionnaire ? { questionnaireId: questionnaire } : {}) },
      })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(id);
  }, [filter, projectId, questionnaire]);

  const create = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/assignments`, {
        method: 'POST',
        body: {
          userId,
          filter,
          ...(name ? { name } : {}),
          quota: quota ?? null,
          ...(questionnaire ? { questionnaireId: questionnaire } : {}),
        },
      }),
    onSuccess: async () => {
      setName('');
      setFilter(undefined);
      setQuota(undefined);
      setError(null);
      setAdding(false);
      await refresh();
    },
    setNote: setError,
  });
  const patch = useSaveMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) =>
      api(`/projects/${projectId}/assignments/${id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    setNote: setError,
  });
  const remove = useSaveMutation({
    mutationFn: (id: string) =>
      api(`/projects/${projectId}/assignments/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    setNote: setError,
  });
  const apply = useSaveMutation({
    mutationFn: () =>
      api<{ assigned: number }>(`/projects/${projectId}/assignments/apply`, {
        method: 'POST',
        body: questionnaire ? { questionnaireId: questionnaire } : {},
      }),
    onSuccess: async (r) => {
      setMessage({ key: 'cases.rules.applied', vars: { count: r.assigned } });
      await refresh();
    },
    setNote: setError,
  });

  // Someone falls ill or leaves: the cases they hold and have not started go to someone else.
  const move = useSaveMutation({
    mutationFn: () =>
      api<{ changed: number }>(`/projects/${projectId}/cases/assign`, {
        method: 'POST',
        // All of their not-started cases, whatever the questionnaire, as the workload counts them.
        body: { fromUserId: moveFrom, userId: moveTo },
      }),
    onSuccess: async (r) => {
      setError(null);
      setMoved({ key: 'cases.rules.moved', vars: { count: r.changed } });
      setMoveFrom('');
      setMoveTo('');
      await refresh();
    },
    setNote: setError,
  });
  const nameOf = (id: string) => people.data?.find((p) => p.userId === id)?.name ?? '';
  const movable = people.data?.find((p) => p.userId === moveFrom)?.workload.assigned ?? 0;

  // A table to compare people by: the person stays in view, the figures scroll sideways, and
  // what a narrower screen leaves out is under each row's "More data" (R2).
  const workloadColumns: DataColumn<Assignee>[] = [
    {
      id: 'person',
      header: t('cases.rules.person'),
      sticky: 'start',
      title: (p) => p.name,
      cell: (p) => (
        <>
          <span className="font-medium">{p.name}</span>
          {/* Their teams, a detail under the name rather than a column of its own. */}
          {p.teams?.length ? (
            <span
              className="block max-w-[12rem] truncate text-xs font-normal text-slate-600"
              title={p.teams.map((tm) => tm.name).join(', ')}
              data-col="teams"
            >
              {p.teams.map((tm) => tm.name).join(', ')}
            </span>
          ) : null}
        </>
      ),
    },
    ...STATUSES.filter((s) => s !== 'fresh').map((s): DataColumn<Assignee> => ({
      id: s,
      header: t(`cases.status.${s}`),
      align: 'end',
      priority: s === 'withdrawn' ? 2 : 1,
      cell: (p) => p.workload[s] ?? 0,
    })),
    {
      id: 'overdue',
      header: <span title={t('cases.rules.overdueHint')}>{t('cases.rules.overdue')}</span>,
      align: 'end',
      cell: (p) => (
        <span className={p.overdue ? 'font-semibold text-red-ink-800' : ''}>
          {p.overdue ?? '—'}
        </span>
      ),
      title: (p) => String(p.overdue ?? '—'),
    },
    // Callbacks only where the project calls: elsewhere the column is always zero.
    ...(usesMode(project.data?.modesEnabled, 'CATI')
      ? [
          {
            id: 'callbacks',
            header: (
              <span title={t('cases.rules.callbacksHint')}>{t('cases.rules.callbacks')}</span>
            ),
            align: 'end',
            priority: 2,
            cell: (p) => p.callbacks ?? 0,
          } satisfies DataColumn<Assignee>,
        ]
      : []),
    {
      id: 'completes-today',
      header: t('cases.rules.completesToday'),
      align: 'end',
      priority: 2,
      cell: (p) => p.completesToday ?? 0,
    },
    {
      id: 'last-contact',
      header: t('cases.rules.lastContact'),
      priority: 3,
      className: 'whitespace-nowrap text-slate-700',
      cell: (p) => (p.lastContactAt ? dateTime(p.lastContactAt) : t('cases.rules.never')),
    },
  ];

  const describe = (src: string | null) => {
    if (!src) return '';
    const p = tryParse(src);
    return p.ok
      ? describeCondition(p.node, {
          ref: (n) => n,
          label: () => null,
          t: (k, v) => t(k, { ...v, ns: 'renderer' }),
        })
      : src;
  };

  return (
    <div className="flex flex-col gap-6">
      {project.data?.settings.assignmentMode === 'pool' ? (
        <p
          className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-ink-950"
          data-testid="pool-mode"
        >
          {t('cases.rules.poolMode')}
        </p>
      ) : null}
      <Card>
        <h2 className="mb-1 text-lg font-semibold">{t('cases.rules.workload')}</h2>
        {people.data?.length ? (
          <DataTable
            data-testid="workload"
            // Inside the card: no frame of its own.
            className=""
            label={t('cases.rules.workload')}
            rows={people.data}
            rowKey={(p) => p.userId}
            rowLabel={(p) => p.name}
            rowProps={(p) => ({ 'data-person': p.email })}
            columns={workloadColumns}
            // On a phone, one line of figures per person instead of label/value pairs.
            card={(p) => (
              <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-slate-700">
                {workloadColumns.slice(1).map((c) => (
                  <span key={c.id} className="whitespace-nowrap">
                    {c.header} <span className="font-semibold text-navy">{c.cell(p)}</span>
                  </span>
                ))}
              </p>
            )}
          />
        ) : (
          <p className="text-sm text-slate-600">{t('cases.rules.noPeople')}</p>
        )}
        {(people.data?.length ?? 0) > 1 ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <button
              type="button"
              className={smallBtn}
              aria-expanded={moving}
              onClick={() => setMoving((m) => !m)}
            >
              {t('cases.rules.move')} <span aria-hidden="true">{moving ? '▴' : '▾'}</span>
            </button>
            {!moving && moved ? <span role="status">{moved}</span> : null}
          </div>
        ) : null}
        {(people.data?.length ?? 0) > 1 && moving ? (
          <form
            className="mt-3 flex flex-col gap-2 rounded-md bg-slate-50 p-3 text-sm"
            aria-label={t('cases.rules.move')}
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                moveFrom &&
                moveTo &&
                (await confirm({
                  message: t('cases.rules.confirmMove', {
                    count: movable,
                    from: nameOf(moveFrom),
                    to: nameOf(moveTo),
                  }),
                }))
              )
                move.mutate();
            }}
          >
            <FoldedHelp className="max-w-prose">{t('cases.rules.moveHint')}</FoldedHelp>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-slate-700">{t('cases.rules.moveFrom')}</span>
                <select
                  className={controlCls}
                  value={moveFrom}
                  onChange={(e) => {
                    setMoveFrom(e.target.value);
                    if (e.target.value === moveTo) setMoveTo('');
                    setMoved(null);
                  }}
                >
                  <option value="">{t('cases.list.pickPerson')}</option>
                  {people.data?.map((p) => (
                    <option key={p.userId} value={p.userId}>
                      {t('cases.rules.withAssigned', {
                        name: p.name,
                        count: p.workload.assigned ?? 0,
                      })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-slate-700">{t('cases.rules.moveTo')}</span>
                <select
                  className={controlCls}
                  value={moveTo}
                  onChange={(e) => setMoveTo(e.target.value)}
                >
                  <option value="">{t('cases.list.pickPerson')}</option>
                  {people.data
                    ?.filter((p) => p.userId !== moveFrom)
                    .map((p) => (
                      <option key={p.userId} value={p.userId}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <Button
                type="submit"
                variant="secondary"
                disabled={!moveFrom || !moveTo || moveFrom === moveTo || !movable || move.isPending}
              >
                {t('cases.rules.moveRun', { count: movable })}
              </Button>
              <span role="status" aria-live="polite">
                {moved}
              </span>
            </div>
          </form>
        ) : null}
      </Card>

      <Card className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">{t('cases.rules.rules')}</h2>
        <FoldedHelp className="-mt-2 max-w-prose">{t('cases.rules.intro')}</FoldedHelp>
        {rules.data?.length ? (
          <ul className="flex flex-col gap-2" data-testid="rules">
            {rules.data.map((r, i) => {
              const label = r.name ?? t('cases.rules.unnamed', { n: i + 1 });
              return (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center gap-3 rounded-md border border-slate-200 p-3 text-sm"
                >
                  <span className="font-medium">{label}</span>
                  <span>→ {r.userName}</span>
                  <span className="text-slate-700">{describe(r.filter)}</span>
                  {r.quota ? <span className="text-slate-600">≤ {r.quota}</span> : null}
                  {r.matching !== null ? (
                    <span className="text-xs text-slate-600">
                      {t('cases.rules.matching', {
                        matching: r.matching,
                        unassigned: r.unassigned,
                        held: r.assignedToUser,
                      })}
                    </span>
                  ) : null}
                  <label className="ml-auto flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={r.active}
                      onChange={(e) =>
                        patch.mutate({ id: r.id, body: { active: e.target.checked } })
                      }
                    />
                    {t('cases.rules.active')}
                  </label>
                  <button
                    type="button"
                    className={smallBtn}
                    aria-label={t('cases.rules.remove', { name: label })}
                    onClick={async () => {
                      if (
                        await confirm({
                          message: t('cases.rules.confirmRemove', { name: label }),
                          danger: true,
                        })
                      )
                        remove.mutate(r.id);
                    }}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">{t('cases.rules.noRules')}</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={apply.isPending}
            onClick={() => apply.mutate()}
          >
            {t('cases.rules.apply')}
          </Button>
          <span role="status" aria-live="polite" className="text-sm">
            {message}
          </span>
          {/* Errors of the rules, the move and applying them; the add form shows its own. */}
          {adding ? null : <ErrorText>{error}</ErrorText>}
          <Button
            type="button"
            className="ml-auto"
            onClick={() => {
              setError(null);
              setAdding(true);
            }}
          >
            + {t('cases.rules.add')}
          </Button>
        </div>
      </Card>

      {adding ? (
        // A side panel over the rules' panel. React passes a dialog's cancel (Escape) on to the
        // dialogs around it: it stops here, so Escape closes this form and not the rules too.
        <div {...stopCancel}>
          <Drawer
            title={t('cases.rules.add')}
            onClose={closeAdding}
            footer={
              <>
                <Button type="button" variant="secondary" onClick={closeAdding}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="submit"
                  form={formId}
                  busy={create.isPending}
                  disabled={!userId || !filter}
                >
                  {t('cases.rules.add')}
                </Button>
              </>
            }
          >
            <form
              id={formId}
              aria-label={t('cases.rules.add')}
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (userId && filter && !create.isPending) create.mutate();
              }}
            >
              <div className="grid gap-3">
                <TextField label={t('cases.rules.name')} value={name} onChange={setName} />
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-slate-700">{t('cases.rules.who')}</span>
                  <select
                    className={controlCls}
                    value={userId}
                    onChange={(e) => setUserId(e.target.value)}
                  >
                    <option value="">{t('cases.list.pickPerson')}</option>
                    {(people.data ?? []).map((p) => (
                      <option key={p.userId} value={p.userId}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <NumberField
                  label={t('cases.rules.quota')}
                  integer
                  value={quota}
                  onChange={setQuota}
                />
              </div>
              <ConditionBuilder
                label={t('cases.rules.when')}
                value={filter}
                variables={variables}
                onChange={setFilter}
              />
              {preview ? (
                <p className="text-sm" data-testid="rule-preview">
                  {t('cases.rules.preview', preview)}
                </p>
              ) : null}
              <ErrorText>{error}</ErrorText>
            </form>
          </Drawer>
        </div>
      ) : null}
    </div>
  );
}
