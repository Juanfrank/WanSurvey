import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { InfoTip } from '../cases/samplingControls.js';
import { ReadOnlyBadge } from './ReadOnlyBadge.js';
import { useConfirm } from '../ui/confirm.js';
import { inputCls } from '../ui/fields.js';
import { useMe } from '../routes/AppLayout.js';
import {
  Button,
  Card,
  DataTable,
  Drawer,
  ErrorText,
  Field,
  QueryState,
  PageHeader,
  type DataColumn,
} from '../routes/ui.js';
import { useSaveMutation } from '../queries.js';

interface Team {
  id: string;
  name: string;
  leaderId: string | null;
  leaderName: string | null;
  members: { userId: string; name: string; email: string }[];
}

interface Person {
  id: string;
  name: string;
  email: string;
  status: 'active' | 'invited' | 'deactivated';
}

/** Teams of the organisation: a name, a leader and members. */
export function TeamsPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const me = useMe();
  const canManage = !!me.data?.permissions.includes('users.manage');
  const teams = useQuery({
    queryKey: ['teams', me.data?.tenantId],
    queryFn: () => api<Team[]>('/teams'),
    enabled: !!me.data,
  });
  const people = useQuery({
    queryKey: ['team', me.data?.tenantId],
    queryFn: () => api<Person[]>('/users'),
    enabled: !!me.data,
  });
  const [editing, setEditing] = useState<Team | 'new' | null>(null);
  // Kept as a key, so the message follows a change of language.
  const [notice, setNotice] = useState<{ key: string; name: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['teams'] });
  const remove = useSaveMutation({
    mutationFn: (team: Team) => api(`/teams/${team.id}`, { method: 'DELETE' }),
    onSuccess: async (_r, team) => {
      setNotice({ key: 'admin.teamsPage.removed', name: team.name });
    },
    invalidate: [['teams']],
  });

  // On a phone a card each: the name, then the leader, the size and who is in it.
  const columns: DataColumn<Team>[] = [
    {
      id: 'name',
      header: t('admin.teamsPage.name'),
      sticky: 'start',
      maxWidth: '16rem',
      className: 'font-medium',
      cell: (team) => team.name,
    },
    {
      id: 'leader',
      header: t('admin.teamsPage.leader'),
      cell: (team) =>
        team.leaderName ?? <span className="text-slate-500">{t('admin.teamsPage.noLeader')}</span>,
    },
    {
      id: 'size',
      header: t('admin.teamsPage.size'),
      align: 'end',
      className: 'tabular-nums whitespace-nowrap',
      cell: (team) => t('admin.teamsPage.count', { count: team.members.length }),
    },
    {
      id: 'members',
      header: t('admin.teamsPage.members'),
      priority: 2,
      maxWidth: '28rem',
      className: 'text-slate-600',
      cell: (team) => team.members.map((m) => m.name).join(', ') || '—',
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.teams')}
        aside={
          <InfoTip
            id="teams-intro"
            term={t('admin.teams')}
            text={t('admin.teamsPage.intro')}
            align="start"
          />
        }
        actions={
          canManage ? (
            <Button onClick={() => setEditing('new')}>{t('admin.teamsPage.add')}</Button>
          ) : (
            <ReadOnlyBadge id="teams-read-only" text={t('admin.teamsPage.readOnly')} />
          )
        }
      />
      <p
        role="status"
        className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-ink-800 empty:hidden"
      >
        {notice ? t(notice.key, { name: notice.name }) : null}
      </p>
      {remove.isError ? <ErrorText>{t('admin.teamsPage.errors.generic')}</ErrorText> : null}
      <QueryState query={teams}>{null}</QueryState>
      {teams.data && teams.data.length === 0 ? (
        <Card>
          <p className="text-slate-600">{t('admin.teamsPage.none')}</p>
        </Card>
      ) : null}
      {teams.data?.length ? (
        <DataTable
          label={t('admin.teams')}
          rows={teams.data}
          rowKey={(team) => team.id}
          rowLabel={(team) => team.name}
          rowProps={(team) => ({ 'data-team': team.name })}
          busy={teams.isFetching}
          columns={columns}
          moreLabel={(team) => t('admin.teamsPage.actionsFor', { name: team.name })}
          moreActions={
            canManage
              ? (team) => [
                  {
                    type: 'item',
                    id: 'edit',
                    label: t('admin.teamsPage.editMenu'),
                    onSelect: () => setEditing(team),
                  },
                  {
                    type: 'item',
                    id: 'remove',
                    label: t('admin.teamsPage.removeMenu'),
                    onSelect: async () => {
                      if (
                        await confirm({
                          message: t('admin.teamsPage.confirmRemove', { name: team.name }),
                          danger: true,
                        })
                      )
                        remove.mutate(team);
                    },
                  },
                ]
              : undefined
          }
        />
      ) : null}
      {editing ? (
        <TeamDialog
          team={editing === 'new' ? null : editing}
          people={(people.data ?? []).filter((p) => p.status !== 'deactivated')}
          onClose={() => setEditing(null)}
          onSaved={async (name, created) => {
            setEditing(null);
            setNotice({ key: created ? 'admin.teamsPage.created' : 'admin.teamsPage.saved', name });
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function TeamDialog({
  team,
  people,
  onClose,
  onSaved,
}: {
  team: Team | null;
  people: Person[];
  onClose(): void;
  onSaved(name: string, created: boolean): Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(team?.name ?? '');
  const [leaderId, setLeaderId] = useState(team?.leaderId ?? '');
  const [members, setMembers] = useState(() => new Set(team?.members.map((m) => m.userId) ?? []));
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(q)) : people;
  }, [people, filter]);
  const save = useSaveMutation({
    mutationFn: () => {
      const body = { name: name.trim(), leaderId: leaderId || null, memberIds: [...members] };
      return team
        ? api(`/teams/${team.id}`, { method: 'PATCH', body })
        : api('/teams', { method: 'POST', body });
    },
    onSuccess: () => onSaved(name.trim(), !team),
  });
  const error = save.error;
  const code = error instanceof ApiError ? error.code : undefined;
  const formId = useId();
  return (
    <Drawer
      title={team ? t('admin.teamsPage.edit', { name: team.name }) : t('admin.teamsPage.add')}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('admin.teamsPage.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!name.trim() || save.isPending}>
            {team ? t('admin.teamsPage.save') : t('admin.teamsPage.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <div className="grid gap-3">
          <Field
            id="team-name"
            label={t('admin.teamsPage.name')}
            required
            autoFocus
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor="team-leader" className="text-sm font-medium text-slate-700">
              {t('admin.teamsPage.leader')}
            </label>
            <select
              id="team-leader"
              className={`${inputCls} py-2`}
              value={leaderId}
              onChange={(e) => setLeaderId(e.target.value)}
            >
              <option value="">{t('admin.teamsPage.noLeader')}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-slate-700">
            {t('admin.teamsPage.members')}{' '}
            <span className="font-normal text-slate-500">
              ({t('admin.teamsPage.count', { count: members.size })})
            </span>
          </legend>
          <p className="text-xs text-slate-600">{t('admin.teamsPage.membersHint')}</p>
          <input
            type="search"
            aria-label={t('admin.teamsPage.filter')}
            placeholder={t('admin.teamsPage.filter')}
            className={inputCls}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <ul className="grid max-h-[50vh] gap-1 overflow-auto rounded-md border border-slate-200 p-2">
            {shown.map((p) => (
              <li key={p.id}>
                <label className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={members.has(p.id) || p.id === leaderId}
                    disabled={p.id === leaderId}
                    onChange={(e) => {
                      const next = new Set(members);
                      if (e.target.checked) next.add(p.id);
                      else next.delete(p.id);
                      setMembers(next);
                    }}
                  />
                  <span className="truncate">{p.name}</span>
                  <span className="truncate text-xs text-slate-500">{p.email}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        {error ? (
          <ErrorText>
            {code === 'CONFLICT' || code === 'NOT_A_MEMBER'
              ? t(`admin.teamsPage.errors.${code}`)
              : error instanceof ApiError && error.status === 409
                ? t('admin.teamsPage.errors.CONFLICT')
                : t('admin.teamsPage.errors.generic')}
          </ErrorText>
        ) : null}
      </form>
    </Drawer>
  );
}
