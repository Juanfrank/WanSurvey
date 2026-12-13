import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_RANK, ROLES } from '@wansurvey/schema';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { usePasswordLogin } from '../auth-methods.js';
import { useMe } from '../routes/AppLayout.js';
import { useMedia } from '../routes/SideDrawer.js';
import { InfoTip } from '../cases/samplingControls.js';
import { Button, Card, DataTable, ErrorText, PageHeader, type MenuEntry } from '../routes/ui.js';
import { matchesGrants } from './roles.js';
import { DeactivateDialog } from './members/DeactivateDialog.js';
import { InviteForm } from './members/InviteForm.js';
import { MemberFilters } from './members/MemberFilters.js';
import { memberColumns } from './members/memberColumns.js';
import {
  rankOf,
  statusOf,
  twoStepOf,
  STATUSES,
  TWO_STEP,
  type Member,
  type Notice,
  type ProjectRow,
  type StatusFilter,
  type TwoStepFilter,
} from './members/model.js';
import { NoticeBar } from './members/NoticeBar.js';
import { RolesDialog } from './members/RolesDialog.js';
import { useSaveMutation } from '../queries.js';

/**
 * The organisation's people and their roles (H5): invite, change roles per project, send an
 * invitation again, close sessions, deactivate and reactivate. The server enforces the rules
 * (no granting above one's own rank, nobody changes their own roles); the page only offers
 * what will be accepted.
 */
export function TeamPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const canManage = !!me.data?.permissions.includes('users.manage');
  const myRank = rankOf(me.data?.memberships ?? []);
  const members = useQuery({
    queryKey: ['team', me.data?.tenantId],
    queryFn: () => api<Member[]>('/users'),
    enabled: !!me.data,
  });
  const projects = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<ProjectRow[]>('/projects'),
    enabled: !!me.data,
  });
  const projectName = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p.name])),
    [projects.data],
  );
  // Status and two-step filters live in the address: the administration overview links here
  // with one already on.
  // Without password sign-in (Microsoft only) the app's two-step verification never applies:
  // Microsoft's MFA does, so its column, filter and chip are not shown (nor an old link's filter).
  const passwords = usePasswordLogin();
  const search = useSearch({ from: '/app/admin/users' });
  const navigate = useNavigate();
  const status: StatusFilter = (STATUSES as readonly string[]).includes(search.status ?? '')
    ? (search.status as StatusFilter)
    : '';
  const twoStep: TwoStepFilter =
    passwords && (TWO_STEP as readonly string[]).includes(search.twoStep ?? '')
      ? (search.twoStep as TwoStepFilter)
      : '';
  // From the address as it is when it runs, so removing both chips at once keeps neither.
  const setFilter = (k: 'status' | 'twoStep', v: string) =>
    void navigate({
      to: '/admin/users',
      search: (prev: { status?: string; twoStep?: string }) => ({
        status: prev.status || undefined,
        twoStep: prev.twoStep || undefined,
        [k]: v || undefined,
      }),
      replace: true,
    });
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  // Opened from a project's people: the invitation starts with a role in that project.
  const [inviting, setInviting] = useState(!!search.invite);
  const closeInvite = () => {
    setInviting(false);
    if (search.invite)
      void navigate({
        to: '/admin/users',
        search: (prev: { status?: string; twoStep?: string }) => ({
          status: prev.status || undefined,
          twoStep: prev.twoStep || undefined,
        }),
        replace: true,
      });
  };
  const [editing, setEditing] = useState<Member | null>(null);
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);

  const grantable = ROLES.filter((r) => ROLE_RANK[r] <= myRank);
  const errorText = (e: unknown) =>
    e instanceof ApiError && e.code === 'DOMAIN_NOT_ALLOWED'
      ? Array.isArray(e.body.domains) && e.body.domains.length
        ? t('team.errors.domain', { domains: e.body.domains.join(', ') })
        : t('team.errors.noDomain')
      : e instanceof ApiError && e.status === 409
        ? t('team.errors.CONFLICT')
        : e instanceof ApiError && e.status === 403
          ? t('team.errors.FORBIDDEN')
          : e instanceof ApiError && e.code === 'REASON_REQUIRED'
            ? t('team.projectPeople.reasonRequired')
            : t('team.errors.generic');
  const refresh = () => qc.invalidateQueries({ queryKey: ['team'] });
  const act = useSaveMutation({
    mutationFn: async ({ m, action }: { m: Member; action: string }) => {
      const res = await api<{ invitationLink?: string } | undefined>(`/users/${m.id}/${action}`, {
        method: 'POST',
      });
      return { m, action, link: res?.invitationLink };
    },
    onSuccess: async ({ m, action, link }) => {
      setError(null);
      setLeaving(null);
      setNotice(
        action === 'resend-invitation'
          ? { key: 'team.done.resent', vars: { email: m.email }, link }
          : action === 'force-logout'
            ? { key: 'team.done.logout', vars: { name: m.name } }
            : action === 'deactivate'
              ? { key: 'team.done.deactivated', vars: { name: m.name }, undo: m }
              : { key: 'team.done.reactivated', vars: { name: m.name } },
      );
    },
    invalidate: [['team']],
    onError: (e) => {
      setLeaving(null);
      setNotice(null);
      setError(errorText(e));
    },
  });

  const q = query.trim().toLowerCase();
  const shown = (members.data ?? []).filter(
    (m) =>
      (!q || m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)) &&
      (!status || statusOf(m) === status) &&
      twoStepOf(m, twoStep) &&
      matchesGrants(m.memberships, roleFilter, projectFilter),
  );
  const canSeeActivity = !!me.data?.permissions.includes('audit.read');
  const tablet = useMedia('(min-width: 600px) and (max-width: 1023px)');
  const manageable = (m: Member) =>
    canManage &&
    m.id !== me.data?.user.id &&
    rankOf(m.memberships) <= myRank &&
    !(m.memberships.some((g) => g.role === 'owner') && myRank < ROLE_RANK.owner);

  const entriesFor = (m: Member): MenuEntry[] => [
    {
      type: 'item',
      id: 'roles',
      // Someone waiting for a role: what the row's button says (in «⋯» on a tablet).
      label: m.awaitingRole ? t('team.assignRole') : t('team.editRoles'),
      onSelect: () => setEditing(m),
    },
    ...(m.status === 'invited'
      ? [
          {
            type: 'item' as const,
            id: 'resend',
            label: t('team.resend'),
            onSelect: () => act.mutate({ m, action: 'resend-invitation' }),
          },
        ]
      : []),
    ...(m.status === 'active'
      ? [
          {
            type: 'item' as const,
            id: 'logout',
            label: t('team.forceLogout'),
            onSelect: () => act.mutate({ m, action: 'force-logout' }),
          },
        ]
      : []),
    ...(canSeeActivity
      ? [
          {
            type: 'item' as const,
            id: 'activity',
            label: t('team.activity'),
            onSelect: () => void navigate({ to: '/admin/audit', search: { actor: m.id } }),
          },
        ]
      : []),
    { type: 'separator' },
    m.status === 'deactivated'
      ? {
          type: 'item',
          id: 'reactivate',
          label: t('team.reactivate'),
          onSelect: () => act.mutate({ m, action: 'reactivate' }),
        }
      : {
          type: 'item',
          id: 'deactivate',
          label: t('team.deactivate'),
          onSelect: () => setLeaving(m),
        },
  ];

  const columns = memberColumns({ t, meId: me.data?.user.id, passwords, projectName });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('team.title')}
        aside={
          <InfoTip id="team-intro" term={t('team.title')} text={t('team.intro')} align="start" />
        }
        actions={
          canManage ? (
            <Button onClick={() => setInviting(true)}>{t('team.invite.open')}</Button>
          ) : null
        }
      />
      {notice ? (
        <NoticeBar
          notice={notice}
          members={members.data}
          pending={act.isPending}
          onReactivate={(m) => act.mutate({ m, action: 'reactivate' })}
        />
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      {inviting && canManage ? (
        <InviteForm
          passwords={passwords}
          grantable={grantable}
          projects={projects.data ?? []}
          projectId={search.invite}
          onCancel={closeInvite}
          onInvited={async (email, link) => {
            closeInvite();
            setError(null);
            setNotice({ key: 'team.done.invited', vars: { email }, link });
            await refresh();
          }}
          errorText={errorText}
        />
      ) : null}
      <Card className="flex flex-col gap-3 p-4!">
        <MemberFilters
          members={members.data}
          projects={projects.data}
          projectName={projectName}
          count={shown.length}
          passwords={passwords}
          query={query}
          setQuery={setQuery}
          status={status}
          twoStep={twoStep}
          roleFilter={roleFilter}
          projectFilter={projectFilter}
          setFilter={setFilter}
          setRoleFilter={setRoleFilter}
          setProjectFilter={setProjectFilter}
        />
        <DataTable
          label={t('team.title')}
          className=""
          data-testid="team"
          rows={shown}
          rowKey={(m) => m.id}
          rowLabel={(m) => m.name}
          rowProps={(m) => ({ 'data-member': m.email, 'data-status': statusOf(m) })}
          busy={members.isFetching}
          columns={columns}
          // Someone waiting for a role: giving one is the thing to do, in view on a computer and
          // on a card. On a tablet it is the first entry of the row's «⋯»: one row's button would
          // widen the fixed actions column of every row over their status (R2).
          primaryAction={(m) =>
            m.awaitingRole && manageable(m) && !tablet ? (
              <Button
                type="button"
                size="sm"
                className="whitespace-nowrap"
                aria-label={t('team.assignRoleFor', { name: m.name })}
                onClick={() => setEditing(m)}
              >
                {t('team.assignRole')}
              </Button>
            ) : null
          }
          // On a phone every card shows what is done most with someone: changing their roles.
          cardAction={(m) =>
            manageable(m) ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                aria-label={t('team.editRolesFor', { name: m.name })}
                onClick={() => setEditing(m)}
              >
                {t('team.editRoles')}
              </Button>
            ) : null
          }
          moreActions={(m) => (manageable(m) ? entriesFor(m) : [])}
          moreLabel={(m) => t('team.actions', { name: m.name })}
        />
        {canManage ? null : <p className="text-xs text-slate-600">{t('team.readOnly')}</p>}
      </Card>
      {leaving ? (
        <DeactivateDialog
          member={leaving}
          pending={act.isPending}
          onCancel={() => setLeaving(null)}
          onConfirm={() => act.mutate({ m: leaving, action: 'deactivate' })}
        />
      ) : null}
      {editing ? (
        <RolesDialog
          member={editing}
          grantable={grantable}
          projects={projects.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setNotice({ key: 'team.done.roles', vars: { name: editing.name } });
            setError(null);
            setEditing(null);
            await refresh();
          }}
          errorText={errorText}
        />
      ) : null}
    </div>
  );
}
