import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { externalAccessOpened, ROLE_RANK, ROLES, type Role, must } from '@wansurvey/schema';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { clipboard } from '../browser.js';
import { usePasswordLogin } from '../auth-methods.js';
import { type RolesView } from '../admin/permissions.js';
import { Dialog } from '../designer/Dialog.js';
import { FoldedHelp, inputCls } from '../designer/fields.js';
import { dateTime } from '../format.js';
import { useMe } from '../routes/AppLayout.js';
import { useMedia } from '../routes/SideDrawer.js';
import { InfoTip } from '../cases/samplingControls.js';
import {
  Button,
  Card,
  DataTable,
  Drawer,
  ErrorText,
  Field,
  FilterBar,
  PageHeader,
  type ActiveFilter,
  type DataColumn,
  type MenuEntry,
} from '../routes/ui.js';
import { ExternalReason } from './ExternalReason.js';
import { RoleGuide } from './RoleGuide.js';
import { matchesGrants, redundantRows } from './roles.js';

interface Grant {
  role: Role;
  projectId: string | null;
}

interface Member {
  id: string;
  email: string;
  name: string;
  firstName: string | null;
  totpEnabled: boolean;
  status: 'active' | 'invited' | 'deactivated';
  idCode: string | null;
  memberships: Grant[];
  awaitingRole: boolean;
  /** May sign in with a password, so must set up two-step verification (from the API). */
  twoStepRequired?: boolean;
  /** Has a password; without one the person signs in with Microsoft only (its MFA applies). */
  hasPassword?: boolean;
  /** Open cases per project; `onDevice` of them are checked out to a device. */
  workload: {
    projectId: string;
    projectName: string;
    open: number;
    onDevice: number;
    deviceSince: string | null;
  }[];
}

/** A message after an action, kept as a key so it follows a change of language. */
interface Notice {
  key: string;
  vars: Record<string, string>;
  /** Deactivated just now: the message offers to undo it. */
  undo?: Member;
  /** The invitation's link, to pass on by other means than e-mail (none set up yet). */
  link?: string;
}

interface ProjectRow {
  id: string;
  name: string;
}

type StatusFilter = '' | 'active' | 'invited' | 'deactivated' | 'awaiting';
const STATUSES = ['active', 'invited', 'awaiting', 'deactivated'] as const;

/** Two-step sign-in: not set up at all, or not set up although they sign in with a password. */
type TwoStepFilter = '' | 'off' | 'required';
const TWO_STEP = ['off', 'required'] as const;

/** The highest organisation-wide rank among some grants (project roles do not count). */
const rankOf = (grants: { role: string; projectId: string | null }[]) =>
  Math.max(0, ...grants.filter((g) => g.projectId === null).map((g) => ROLE_RANK[g.role as Role]));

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
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const undo = notice?.undo;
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
  const act = useMutation({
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
      await refresh();
    },
    onError: (e) => {
      setLeaving(null);
      setNotice(null);
      setError(errorText(e));
    },
  });

  const statusOf = (m: Member): StatusFilter => (m.awaitingRole ? 'awaiting' : m.status);
  // Active people only: an invitation or a deactivated account has nothing to set up yet.
  const twoStepOf = (m: Member, f: TwoStepFilter) =>
    !f || (m.status === 'active' && !m.totpEnabled && (f === 'off' || !!m.twoStepRequired));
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

  const chips: ActiveFilter[] = [
    ...(status
      ? [
          {
            id: 'status',
            label: t('team.statusFilter'),
            value: t(`team.status.${status}`),
            onRemove: () => setFilter('status', ''),
          },
        ]
      : []),
    ...(twoStep
      ? [
          {
            id: 'twoStep',
            label: t('team.twoStepFilter'),
            value: t(`team.twoStep.${twoStep}`),
            onRemove: () => setFilter('twoStep', ''),
          },
        ]
      : []),
    ...(roleFilter
      ? [
          {
            id: 'role',
            label: t('team.roleFilter'),
            value: t(`team.roleNames.${roleFilter}`),
            onRemove: () => setRoleFilter(''),
          },
        ]
      : []),
    ...(projectFilter
      ? [
          {
            id: 'project',
            label: t('team.projectFilter'),
            value: projectName.get(projectFilter) ?? '…',
            onRemove: () => setProjectFilter(''),
          },
        ]
      : []),
  ];
  const scope = (g: Grant) =>
    g.projectId
      ? t('team.inProject', { project: projectName.get(g.projectId) ?? '…' })
      : t('team.wholeOrg');
  const grantText = (g: Grant) => `${t(`team.roleNames.${g.role}`)} · ${scope(g)}`;

  // On a phone a card each: the name and e-mail, the status and the roles; the open cases and
  // the two-step sign-in under "More data".
  const allColumns: DataColumn<Member>[] = [
    {
      id: 'person',
      header: t('team.columns.person'),
      sticky: 'start',
      title: (m) => `${m.name}\n${m.email}`,
      cell: (m) => (
        <>
          <div className="max-w-[16rem] truncate font-medium">
            {m.name}
            {m.id === me.data?.user.id ? (
              <span className="ml-1 font-normal text-slate-500">({t('team.you')})</span>
            ) : null}
            {m.idCode ? (
              <span className="ml-2 font-mono text-xs font-normal text-slate-500">{m.idCode}</span>
            ) : null}
          </div>
          <div className="max-w-[16rem] truncate text-sm font-normal text-slate-600">{m.email}</div>
        </>
      ),
    },
    {
      id: 'roles',
      header: t('team.columns.roles'),
      title: (m) => m.memberships.map(grantText).join('\n') || undefined,
      cell: (m) => {
        // Two roles in view, one per line; the others behind "+n", named in full.
        const first = m.memberships.slice(0, 2);
        const rest = m.memberships.slice(2);
        return m.memberships.length ? (
          <ul className={`flex flex-col ${m.status === 'deactivated' ? 'text-slate-500' : ''}`}>
            {first.map((g, i) => (
              <li key={i} className="flex min-w-0 items-center whitespace-nowrap">
                <span className="max-w-[12rem] min-w-0 truncate">
                  <span className="font-medium">{t(`team.roleNames.${g.role}`)}</span>{' '}
                  <span className="text-slate-600">· {scope(g)}</span>
                </span>
                {i === 1 && rest.length ? (
                  <span className="ml-1.5 flex-none rounded-full bg-slate-100 px-1.5 text-xs font-semibold text-slate-700">
                    <span aria-hidden="true">+{rest.length}</span>
                    <span className="sr-only">{rest.map(grantText).join(', ')}</span>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <span className="whitespace-nowrap text-slate-500">{t('team.noRoles')}</span>
        );
      },
    },
    {
      id: 'cases',
      header: t('team.columns.cases'),
      // Left out under 1024 px (under the row's ⌄, and on a card): the status keeps its place.
      priority: 3,
      align: 'end',
      className: 'tabular-nums',
      cell: (m) => <OpenCases member={m} />,
    },
    {
      id: 'status',
      header: t('team.columns.status'),
      card: 'status',
      maxWidth: '10rem',
      cell: (m) => (
        <>
          <StatusChip status={statusOf(m)} />
          {m.status === 'deactivated' && m.memberships.length ? (
            <div className="mt-0.5 text-xs text-slate-600">{t('team.rolesInactive')}</div>
          ) : null}
        </>
      ),
    },
    {
      id: 'security',
      priority: 3,
      className: 'whitespace-nowrap',
      header: (
        <span title={t('team.columns.security')}>
          <span aria-hidden="true">{t('team.columns.securityShort')}</span>
          <span className="sr-only">{t('team.columns.security')}</span>
        </span>
      ),
      cell: (m) =>
        m.totpEnabled ? (
          t('team.totpOn')
        ) : m.hasPassword === false ? (
          <span title={t('team.totpMicrosoftHint')}>{t('team.totpMicrosoft')}</span>
        ) : (
          t('team.totpOff')
        ),
    },
  ];
  const columns = allColumns.filter((c) => passwords || c.id !== 'security');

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
        <p
          role="status"
          className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-ink-800"
        >
          {t(notice.key, notice.vars)}
          {notice.link ? <InvitationLink link={notice.link} /> : null}
          {undo && members.data?.find((x) => x.id === undo.id)?.status === 'deactivated' ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="ml-3"
              disabled={act.isPending}
              onClick={() => act.mutate({ m: undo, action: 'reactivate' })}
            >
              {t('team.reactivate')}
            </Button>
          ) : null}
        </p>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      {inviting ? (
        <InviteForm
          passwords={passwords}
          grantable={grantable}
          projects={projects.data ?? []}
          onCancel={() => setInviting(false)}
          onInvited={async (email, link) => {
            setInviting(false);
            setError(null);
            setNotice({ key: 'team.done.invited', vars: { email }, link });
            await refresh();
          }}
          errorText={errorText}
        />
      ) : null}
      <Card className="flex flex-col gap-3 p-4!">
        <FilterBar
          search={{ value: query, onChange: setQuery, label: t('team.search') }}
          active={chips}
          count={t('team.count', { count: shown.length })}
        >
          <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.statusFilter')}</span>
            <select
              className={inputCls}
              value={status}
              onChange={(e) => setFilter('status', e.target.value)}
            >
              <option value="">{t('team.allStatuses')}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`team.status.${s}`)} (
                  {(members.data ?? []).filter((m) => statusOf(m) === s).length})
                </option>
              ))}
            </select>
          </label>
          {passwords ? (
            <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{t('team.twoStepFilter')}</span>
              <select
                className={inputCls}
                value={twoStep}
                onChange={(e) => setFilter('twoStep', e.target.value)}
              >
                <option value="">{t('team.twoStep.any')}</option>
                {TWO_STEP.map((f) => (
                  <option key={f} value={f}>
                    {t(`team.twoStep.${f}`)} (
                    {(members.data ?? []).filter((m) => twoStepOf(m, f)).length})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.roleFilter')}</span>
            <select
              className={inputCls}
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              <option value="">{t('team.allRoles')}</option>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`team.roleNames.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.projectFilter')}</span>
            <select
              className={inputCls}
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="">{t('team.allProjects')}</option>
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </FilterBar>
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

/** How many open cases the person has, and how many of them are on a device. */
function OpenCases({ member }: { member: Member }) {
  const { t } = useTranslation();
  const open = member.workload.reduce((n, w) => n + w.open, 0);
  const onDevice = member.workload.reduce((n, w) => n + w.onDevice, 0);
  return (
    <>
      <div>{open}</div>
      {onDevice ? (
        <div className="whitespace-nowrap text-xs text-amber-ink-800">
          {t('team.onDevice', { count: onDevice })}
        </div>
      ) : null}
    </>
  );
}

/**
 * Deactivating someone: what it does, and the open cases they leave behind (per project, with
 * those on a device), so they can be reassigned first.
 */
function DeactivateDialog({
  member,
  pending,
  onCancel,
  onConfirm,
}: {
  member: Member;
  pending: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      title={t('team.deactivateDialog.title', { name: member.name })}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('team.invite.cancel')}
          </Button>
          <Button type="button" disabled={pending} onClick={onConfirm}>
            {t('team.deactivateDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-slate-700">{t('team.deactivateDialog.body')}</p>
        {member.workload.length ? (
          <div className="rounded-md bg-amber-50 px-3 py-2 text-amber-ink-800">
            <ul className="flex flex-col gap-2" data-testid="deactivate-cases">
              {member.workload.map((w) => (
                <li key={w.projectId}>
                  <span className="font-medium">
                    {t('team.deactivateDialog.cases', {
                      count: w.open,
                      project: w.projectName,
                    })}
                  </span>
                  {' · '}
                  <Link
                    to="/projects/$projectId"
                    params={{ projectId: w.projectId }}
                    search={{ tab: 'cases' }}
                    className="font-medium text-indigo-ink-700 underline"
                  >
                    {t('team.deactivateDialog.openCases', { project: w.projectName })}
                  </Link>
                  {w.onDevice ? (
                    <p className="mt-0.5">
                      {t('team.deactivateDialog.onDevice', {
                        count: w.onDevice,
                        date: w.deviceSince ? dateTime(w.deviceSince) : '…',
                      })}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="mt-2">{t('team.deactivateDialog.reassign')}</p>
          </div>
        ) : (
          <p className="text-slate-600">{t('team.deactivateDialog.noCases')}</p>
        )}
      </div>
    </Dialog>
  );
}

function StatusChip({ status }: { status: StatusFilter }) {
  const { t } = useTranslation();
  const tone =
    status === 'active'
      ? 'bg-emerald-50 text-emerald-ink-800'
      : status === 'invited'
        ? 'bg-indigo-50 text-indigo-ink-700'
        : status === 'awaiting'
          ? 'bg-amber-50 text-amber-ink-800'
          : 'bg-slate-100 text-slate-700';
  return (
    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      {status ? t(`team.status.${status}`) : ''}
    </span>
  );
}

/** One row per role: which role, and for the whole organisation or one project. */
function RolesEditor({
  value,
  onChange,
  grantable,
  projects,
}: {
  value: Grant[];
  onChange(v: Grant[]): void;
  grantable: readonly Role[];
  projects: ProjectRow[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const me = useMe();
  const canSeeMatrix = !!me.data?.permissions.includes('tenant.manage');
  // What each role may do here (an organisation can change it): a row whose permissions
  // another row already gives where it applies adds nothing.
  const view = useQuery({
    queryKey: ['tenant-roles', me.data?.tenantId],
    queryFn: () => api<RolesView>('/tenant/roles'),
    enabled: !!me.data,
    staleTime: 60_000,
  });
  const permissions = useMemo(
    () =>
      view.data
        ? Object.fromEntries(view.data.roles.map((r) => [r.role, r.permissions]))
        : undefined,
    [view.data],
  );
  // For each row, the row that already gives everything it gives, or null.
  const redundant = redundantRows(value, permissions).map((by) =>
    by === null ? null : must(value[by], `role row ${by}`),
  );
  const scopeName = (p: string | null) =>
    p === null ? t('team.wholeOrg') : (projects.find((x) => x.id === p)?.name ?? '…');
  const set = (i: number, g: Partial<Grant>) =>
    onChange(value.map((x, j) => (j === i ? { ...x, ...g } : x)));
  return (
    <fieldset
      className="flex flex-col gap-2"
      // Named by the title alone, not by the (i) button beside it.
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-help`}
    >
      <legend className="flex items-center text-sm font-medium text-slate-700">
        <span id={`${id}-title`}>{t('team.roles.title')}</span>
        {/* How the rows work is general help: behind the (i), not a paragraph in the form. */}
        <InfoTip
          id="team-roles-help"
          term={t('team.roles.title')}
          text={`${t('team.roles.help')} ${t('team.roles.rankNote')}`}
          align="start"
        />
      </legend>
      <p id={`${id}-help`} className="sr-only">
        {t('team.roles.help')} {t('team.roles.rankNote')}
      </p>
      <RoleGuide roles={grantable} />
      {canSeeMatrix ? (
        <Link
          to="/admin/roles"
          target="_blank"
          // A link on its own: 44 px tall on a touch screen (R8).
          className="self-start text-sm font-medium text-indigo-ink-700 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          {t('team.roles.allPermissions')}
        </Link>
      ) : null}
      {value.map((g, i) => (
        <div
          key={i}
          className="flex flex-wrap items-end gap-x-2 gap-y-1 rounded-md border border-slate-200 px-3 py-2"
          data-testid="role-row"
        >
          {/* A short label above each field; what the role does goes under the whole row. */}
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.roles.roleLabel')}</span>
            <select
              className={inputCls}
              value={g.role}
              aria-label={t('team.roles.role', { n: i + 1 })}
              aria-describedby={`${id}-hint-${i}`}
              onChange={(e) => set(i, { role: e.target.value as Role })}
            >
              {/* A role the person already has stays listed even above one's own rank. */}
              {ROLES.filter((r) => grantable.includes(r) || r === g.role).map((r) => (
                <option key={r} value={r} disabled={!grantable.includes(r)}>
                  {t(`team.roleNames.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('team.roles.scopeLabel')}</span>
            <select
              className={inputCls}
              value={g.projectId ?? ''}
              aria-label={t('team.roles.scope', { n: i + 1 })}
              onChange={(e) => set(i, { projectId: e.target.value || null })}
            >
              <option value="">{t('team.wholeOrg')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:border-red-600"
            aria-label={t('team.roles.remove', { n: i + 1 })}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            ✕
          </button>
          <p id={`${id}-hint-${i}`} className="basis-full text-xs text-slate-600">
            {t(`team.roleHints.${g.role}`)}
          </p>
          {redundant[i] ? (
            <p className="basis-full text-sm text-amber-ink-800" data-testid="redundant-row">
              {t('team.roles.redundant', {
                role: t(`team.roleNames.${redundant[i].role}`),
                scope: scopeName(redundant[i].projectId),
              })}
            </p>
          ) : null}
        </div>
      ))}
      {!value.length ? (
        <p className="text-sm text-amber-ink-800">{t('team.roles.noneWarning')}</p>
      ) : null}
      <div>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            const role = grantable.includes('interviewer') ? 'interviewer' : grantable[0];
            // Nobody without a role to grant edits roles; nothing to add then.
            if (role) onChange([...value, { role, projectId: null }]);
          }}
        >
          {t('team.roles.add')}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * What the new roles open to someone of the client organisation (interviews, recordings,
 * personal data), by this organisation's permissions: the server asks for a reason then.
 */
function useExternalOpens(before: readonly Grant[], after: readonly Grant[]): string[] {
  const me = useMe();
  const view = useQuery({
    queryKey: ['tenant-roles', me.data?.tenantId],
    queryFn: () => api<RolesView>('/tenant/roles'),
    enabled: !!me.data,
    staleTime: 60_000,
  });
  if (!view.data) return [];
  const matrix = Object.fromEntries(view.data.roles.map((r) => [r.role, r.permissions]));
  return externalAccessOpened(before, after, matrix);
}

function InviteForm({
  passwords,
  grantable,
  projects,
  onCancel,
  onInvited,
  errorText,
}: {
  /**
   * Password sign-in exists. Without it (Microsoft only) the name is not asked: the directory
   * gives it at the first sign-in.
   */
  passwords: boolean;
  grantable: readonly Role[];
  projects: ProjectRow[];
  onCancel(): void;
  onInvited(email: string, link?: string): Promise<void>;
  errorText(e: unknown): string;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [idCode, setIdCode] = useState('');
  const [grants, setGrants] = useState<Grant[]>([{ role: 'interviewer', projectId: null }]);
  const [reason, setReason] = useState('');
  const opens = useExternalOpens([], grants);
  const reasonOk = !opens.length || reason.trim().length >= 3;
  const invite = useMutation({
    mutationFn: () =>
      api<{ invitationLink?: string } | null>('/users/invite', {
        method: 'POST',
        body: {
          email: email.trim(),
          ...(passwords && name.trim() ? { name: name.trim() } : {}),
          ...(passwords && firstName.trim() ? { firstName: firstName.trim() } : {}),
          ...(idCode.trim() ? { idCode: idCode.trim() } : {}),
          memberships: grants,
          ...(opens.length ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: (r) => onInvited(email.trim(), r?.invitationLink),
  });
  const ok =
    /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(email.trim()) &&
    (!passwords || name.trim()) &&
    grants.length &&
    reasonOk;
  const formId = useId();
  return (
    <Drawer
      title={t('team.invite.title')}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('team.invite.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!ok || invite.isPending}>
            {t('team.invite.send')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        aria-label={t('team.invite.title')}
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) invite.mutate();
        }}
      >
        <FoldedHelp>{t(passwords ? 'team.invite.help' : 'team.invite.helpMicrosoft')}</FoldedHelp>
        <div className="grid gap-3">
          <Field
            id="invite-email"
            label={t('team.invite.email')}
            type="email"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {passwords ? (
            <>
              <Field
                id="invite-name"
                label={t('team.invite.name')}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field
                id="invite-first"
                label={t('team.invite.firstName')}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </>
          ) : (
            <p className="text-xs text-slate-600" data-testid="invite-name-from-directory">
              {t('team.invite.nameFromDirectory')}
            </p>
          )}
          <div>
            <Field
              id="invite-code"
              label={t('team.invite.idCode')}
              value={idCode}
              maxLength={50}
              aria-describedby="invite-code-help"
              onChange={(e) => setIdCode(e.target.value)}
            />
            <p id="invite-code-help" className="mt-1 text-xs text-slate-600">
              {t('team.invite.idCodeHelp')}
            </p>
          </div>
        </div>
        <RolesEditor
          value={grants}
          onChange={setGrants}
          grantable={grantable}
          projects={projects}
        />
        <ExternalReason opens={opens} reason={reason} onReason={setReason} />
        {invite.isError ? <ErrorText>{errorText(invite.error)}</ErrorText> : null}
      </form>
    </Drawer>
  );
}

function RolesDialog({
  member,
  grantable,
  projects,
  onClose,
  onSaved,
  errorText,
}: {
  member: Member;
  grantable: readonly Role[];
  projects: ProjectRow[];
  onClose(): void;
  onSaved(): Promise<void>;
  errorText(e: unknown): string;
}) {
  const { t } = useTranslation();
  const [grants, setGrants] = useState<Grant[]>(member.memberships);
  const [reason, setReason] = useState('');
  const opens = useExternalOpens(member.memberships, grants);
  const save = useMutation({
    mutationFn: () =>
      api(`/users/${member.id}/memberships`, {
        method: 'PUT',
        body: { memberships: grants, ...(opens.length ? { reason: reason.trim() } : {}) },
      }),
    onSuccess: onSaved,
  });
  return (
    <Dialog
      title={t('team.roles.dialogTitle', { name: member.name })}
      onClose={onClose}
      wide
      // Kept in view under the rows, however many roles there are.
      footer={
        <>
          {/* The error beside the button that caused it, in view however far the body scrolls. */}
          {save.isError ? (
            <div className="mr-auto basis-full sm:basis-auto">
              <ErrorText>{errorText(save.error)}</ErrorText>
            </div>
          ) : null}
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('team.invite.cancel')}
          </Button>
          <Button
            type="button"
            disabled={opens.length > 0 && reason.trim().length < 3}
            busy={save.isPending}
            onClick={() => save.mutate()}
          >
            {t('team.roles.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <RolesEditor
          value={grants}
          onChange={setGrants}
          grantable={grantable}
          projects={projects}
        />
        <ExternalReason opens={opens} reason={reason} onReason={setReason} />
      </div>
    </Dialog>
  );
}

/** The invitation's link with a button to copy it: to send by chat or another channel. */
function InvitationLink({ link }: { link: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <span className="mt-2 flex flex-wrap items-center gap-2">
      <span className="w-full">{t('team.invite.linkHelp')}</span>
      <input
        readOnly
        value={link}
        aria-label={t('team.invite.link')}
        onFocus={(e) => e.currentTarget.select()}
        className={`${inputCls} min-w-0 flex-1 bg-white font-mono text-xs`}
        data-testid="invitation-link"
      />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() =>
          void clipboard()
            ?.writeText(link)
            .then(() => setCopied(true))
        }
      >
        {copied ? t('team.invite.copied') : t('team.invite.copy')}
      </Button>
    </span>
  );
}
