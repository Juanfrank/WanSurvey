import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Role } from '@wansurvey/schema';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { Dialog } from '../ui/Dialog.js';
import { FoldedHelp, inputCls } from '../ui/fields.js';
import { useMe } from '../routes/AppLayout.js';
import {
  Button,
  Card,
  DataTable,
  Drawer,
  ErrorText,
  type DataColumn,
  type MenuEntry,
} from '../routes/ui.js';
import { ExternalReason } from './ExternalReason.js';
import { RoleGuide } from './RoleGuide.js';
import { useSaveMutation } from '../queries.js';

interface People {
  members: {
    userId: string;
    name: string;
    email: string;
    status: string;
    role: Role;
    orgRole: Role | null;
  }[];
  candidates: { id: string; name: string; email: string; external?: boolean }[];
  grantable: Role[];
  /** For each role that can be given, what it opens to interviews, recordings or personal data. */
  sensitive?: Partial<Record<Role, string[]>>;
  canManage: boolean;
  /** Who can invite someone new, named to who cannot (empty for who can). */
  inviters?: { name: string; email: string }[];
}

/**
 * The people of one project and their role in it. Administrators and the project's manager
 * change them (the server says which roles each may give); others only look.
 */
export function ProjectPeople({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const people = useQuery({
    queryKey: ['project-people', projectId],
    queryFn: () => api<People>(`/projects/${projectId}/people`),
  });
  const [editing, setEditing] = useState<{ userId?: string; role?: Role } | null>(null);
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);
  // Kept as keys, so the message follows a change of language.
  const [notice, setNotice] = useState<{
    key: string;
    name: string;
    role?: Role;
    count?: number;
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const save = useSaveMutation({
    mutationFn: (v: { userId: string; role: Role | null; reason?: string }) =>
      api(`/projects/${projectId}/people/${v.userId}`, {
        method: 'PUT',
        body: { role: v.role, ...(v.reason ? { reason: v.reason } : {}) },
      }),
    onSuccess: async (_r, v) => {
      const name =
        people.data?.candidates.find((c) => c.id === v.userId)?.name ??
        people.data?.members.find((m) => m.userId === v.userId)?.name ??
        '';
      setEditing(null);
      setRemoving(null);
      setNotice(
        v.role
          ? { key: 'team.projectPeople.saved', name, role: v.role }
          : { key: 'team.projectPeople.removed', name },
      );
    },
    invalidate: [['project-people', projectId]],
    // A refused removal is shown on the page, under the closed dialog.
    onError: () => setRemoving(null),
  });
  /** Several people at once, with one role: one request each, in turn; stops at a refusal. */
  const addMany = async (userIds: string[], role: Role, reason?: string) => {
    if (userIds.length === 1) return save.mutate({ userId: userIds[0] ?? '', role, reason });
    setAdding(true);
    try {
      for (const userId of userIds) await save.mutateAsync({ userId, role, reason });
      setNotice({ key: 'team.projectPeople.savedMany', name: '', role, count: userIds.length });
    } catch {
      // The error is shown in the dialog, which stays open.
    } finally {
      setAdding(false);
    }
  };
  const data = people.data;
  const canInvite = !!me.data?.permissions.includes('users.manage');
  const roleName = (r: Role) => t(`team.roleNames.${r}`);
  const errorText = (e: unknown) =>
    e instanceof ApiError && e.status === 403
      ? t('team.errors.FORBIDDEN')
      : e instanceof ApiError && e.code === 'REASON_REQUIRED'
        ? t('team.projectPeople.reasonRequired')
        : t('team.errors.generic');

  const entriesFor = (m: People['members'][number]): MenuEntry[] => [
    {
      type: 'item',
      id: 'change',
      label: t('team.projectPeople.change', { name: m.name }),
      onSelect: () => setEditing({ userId: m.userId, role: m.role }),
    },
    {
      type: 'item',
      id: 'remove',
      label: t('team.projectPeople.remove', { name: m.name }),
      disabled: save.isPending,
      onSelect: () => setRemoving({ userId: m.userId, name: m.name }),
    },
  ];

  const roleChip = (r: Role) => (
    <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-indigo-ink-700">
      {roleName(r)}
    </span>
  );
  const columns: DataColumn<People['members'][number]>[] = [
    {
      id: 'person',
      header: t('team.projectPeople.person'),
      sticky: 'start',
      maxWidth: '18rem',
      title: (m) => `${m.name} · ${m.email}`,
      cell: (m) => (
        <>
          <span className="block truncate font-medium">{m.name}</span>
          <span className="block truncate text-sm font-normal text-slate-600">{m.email}</span>
        </>
      ),
    },
    {
      id: 'role',
      header: t('team.projectPeople.role'),
      title: (m) => roleName(m.role),
      cell: (m) => roleChip(m.role),
    },
    {
      id: 'orgRole',
      header: t('team.projectPeople.orgRole'),
      priority: 2,
      className: 'text-xs text-slate-600',
      cell: (m) => (m.orgRole ? roleName(m.orgRole) : '—'),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-lg font-semibold">{t('team.projectPeople.title')}</h2>
        {canInvite ? (
          <Link
            to="/admin/users"
            search={{ invite: projectId }}
            className="text-sm font-medium text-indigo-ink-700 hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
          >
            {t('team.projectPeople.invite')}
          </Link>
        ) : null}
        {data?.canManage ? (
          <Button
            className="ml-auto"
            aria-haspopup="dialog"
            data-jump="add-member"
            onClick={() => setEditing({})}
          >
            + {t('team.projectPeople.add')}
          </Button>
        ) : null}
      </div>
      {data && !data.canManage ? (
        <p className="-mt-2 text-sm text-slate-700">{t('team.projectPeople.readOnly')}</p>
      ) : null}
      <FoldedHelp className="-mt-2 max-w-3xl">{t('team.projectPeople.intro')}</FoldedHelp>
      <RoleGuide />
      {notice ? (
        <p
          role="status"
          className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-ink-800"
        >
          {t(notice.key, {
            name: notice.name,
            role: notice.role ? roleName(notice.role) : '',
            count: notice.count,
          })}
        </p>
      ) : null}
      {save.isError && !editing ? <ErrorText>{errorText(save.error)}</ErrorText> : null}
      {data && !data.members.length ? (
        <Card>
          <p className="text-slate-600">{t('team.projectPeople.none')}</p>
        </Card>
      ) : (
        <DataTable
          label={t('team.projectPeople.title')}
          rows={data?.members ?? []}
          rowKey={(m) => m.userId}
          rowLabel={(m) => m.name}
          rowProps={(m) => ({ 'data-person': m.email })}
          busy={people.isLoading}
          columns={columns}
          // On a phone: the name and e-mail, then the role in the project and in the organisation.
          card={(m) => (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {roleChip(m.role)}
              <span className="text-xs text-slate-600">
                {t('team.projectPeople.orgRole')}: {m.orgRole ? roleName(m.orgRole) : '—'}
              </span>
            </div>
          )}
          moreActions={
            data?.canManage
              ? (m) =>
                  data.grantable.includes(m.role) && m.userId !== me.data?.user.id
                    ? entriesFor(m)
                    : []
              : undefined
          }
          moreLabel={(m) => t('team.projectPeople.rowActions', { name: m.name })}
          // On a phone, changing someone's role is in view on their card; removing stays in «⋯».
          cardAction={
            data?.canManage
              ? (m) =>
                  data.grantable.includes(m.role) && m.userId !== me.data?.user.id ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      aria-label={t('team.projectPeople.change', { name: m.name })}
                      onClick={() => setEditing({ userId: m.userId, role: m.role })}
                    >
                      {t('team.projectPeople.changeShort')}
                    </Button>
                  ) : null
              : undefined
          }
        />
      )}
      {removing ? (
        <Dialog
          title={t('team.projectPeople.removeTitle', { name: removing.name })}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setRemoving(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                disabled={save.isPending}
                onClick={() => save.mutate({ userId: removing.userId, role: null })}
              >
                {t('common.remove')}
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-700">{t('team.projectPeople.removeBody')}</p>
        </Dialog>
      ) : null}
      {editing && data ? (
        <PersonDialog
          people={data}
          meId={me.data?.user.id}
          initial={editing}
          pending={save.isPending || adding}
          canInvite={canInvite}
          projectId={projectId}
          error={save.isError ? errorText(save.error) : null}
          onClose={() => {
            save.reset();
            setEditing(null);
          }}
          onSave={(userIds, role, reason) => void addMany(userIds, role, reason)}
        />
      ) : null}
    </div>
  );
}

function PersonDialog({
  people,
  meId,
  initial,
  pending,
  error,
  canInvite,
  projectId,
  onClose,
  onSave,
}: {
  people: People;
  meId: string | undefined;
  initial: { userId?: string; role?: Role };
  pending: boolean;
  error: string | null;
  /** May invite someone not in the organisation yet (a link to Users). */
  canInvite: boolean;
  /** The project the invitation starts in. */
  projectId: string;
  onClose(): void;
  onSave(userIds: string[], role: Role, reason?: string): void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  // Adding: everyone ticked gets the role. Changing: the one person.
  const [ticked, setTicked] = useState<string[]>(initial.userId ? [initial.userId] : []);
  const userId = ticked[0] ?? '';
  // None when this person may grant no role here: then nothing can be saved.
  const [role, setRole] = useState<Role | undefined>(
    initial.role ??
      (people.grantable.includes('interviewer') ? 'interviewer' : people.grantable[0]),
  );
  const [query, setQuery] = useState('');
  const [reason, setReason] = useState('');
  const editing = !!initial.userId;
  const person = people.members.find((m) => m.userId === userId);
  // Someone of the client organisation given access to interviews, recordings or personal
  // data: the dialog says what they will see and asks why (kept in the activity log).
  const external = ticked.some((id) => people.candidates.find((c) => c.id === id)?.external);
  const opens = external && role ? (people.sensitive?.[role] ?? []) : [];
  const needsReason = opens.length > 0;
  const choices = useMemo(() => {
    const inProject = new Set(people.members.map((m) => m.userId));
    const q = query.trim().toLowerCase();
    return people.candidates.filter(
      (c) =>
        c.id !== meId &&
        !inProject.has(c.id) &&
        (!q || `${c.name} ${c.email}`.toLowerCase().includes(q)),
    );
  }, [people, meId, query]);
  return (
    <Drawer
      title={
        editing
          ? t('team.projectPeople.change', { name: person?.name ?? '' })
          : t('team.projectPeople.add')
      }
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!ticked.length || pending || (needsReason && reason.trim().length < 3)}
          >
            {ticked.length > 1
              ? t('team.projectPeople.addMany', { count: ticked.length })
              : t('common.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ticked.length && role && (!needsReason || reason.trim().length >= 3))
            onSave(ticked, role, needsReason ? reason.trim() : undefined);
        }}
      >
        {editing ? null : (
          // One search box over the list, and as many people as needed ticked in it.
          <div className="flex flex-col gap-1">
            <label htmlFor="pp-person" className="text-sm font-medium text-slate-700">
              {t('team.projectPeople.choose')}
            </label>
            <input
              id="pp-person"
              type="search"
              placeholder={t('team.projectPeople.search')}
              aria-describedby="pp-person-count"
              className={inputCls}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <fieldset
              className="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border border-slate-200 p-1"
              aria-label={t('team.projectPeople.choices')}
              data-testid="pp-choices"
            >
              {choices.map((c) => (
                <label
                  key={c.id}
                  className="flex min-h-11 items-center gap-2 rounded px-2 py-1 text-sm has-[:checked]:bg-indigo-50"
                >
                  <input
                    type="checkbox"
                    checked={ticked.includes(c.id)}
                    onChange={(e) =>
                      setTicked((cur) =>
                        e.target.checked ? [...cur, c.id] : cur.filter((x) => x !== c.id),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="font-medium">{c.name}</span>{' '}
                    <span className="break-all text-slate-600">{c.email}</span>
                  </span>
                </label>
              ))}
              {choices.length ? null : (
                <p className="px-2 py-1 text-sm text-slate-600">
                  {t('team.projectPeople.noMatch')}
                </p>
              )}
            </fieldset>
            <p id="pp-person-count" className="text-xs text-slate-600" aria-live="polite">
              {t('team.projectPeople.ticked', { count: ticked.length })}
            </p>
            {canInvite ? (
              <Link
                to="/admin/users"
                search={{ invite: projectId }}
                className="text-sm font-medium text-indigo-ink-700 underline hover:no-underline"
              >
                {t('team.projectPeople.notListed')}
              </Link>
            ) : (
              <AskToInvite inviters={people.inviters ?? []} />
            )}
          </div>
        )}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-slate-700">
            {t('team.projectPeople.role')}
          </legend>
          {people.grantable.map((r) => (
            <label
              key={r}
              className="flex items-start gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50"
            >
              <input
                type="radio"
                name="pp-role"
                className="mt-0.5"
                checked={role === r}
                onChange={() => setRole(r)}
              />
              <span>
                <span className="font-medium">{t(`team.roleNames.${r}`)}</span>
                <span className="block text-xs text-slate-600">{t(`team.roleHints.${r}`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <ExternalReason opens={opens} reason={reason} onReason={setReason} />
        <RoleGuide roles={people.grantable} />
        {error ? <ErrorText>{error}</ErrorText> : null}
      </form>
    </Drawer>
  );
}

/**
 * Who cannot invite is told who can (the organisation's administrators) and can write to them
 * from here, rather than ending the search at "nobody matches".
 */
function AskToInvite({ inviters }: { inviters: { name: string; email: string }[] }) {
  const { t } = useTranslation();
  const mailto = (email: string) =>
    `mailto:${email}?subject=${encodeURIComponent(t('team.projectPeople.askSubject'))}&body=${encodeURIComponent(t('team.projectPeople.askBody'))}`;
  return (
    <div className="text-sm text-slate-700" data-testid="ask-to-invite">
      <p>{t(inviters.length ? 'team.projectPeople.askInvite' : 'team.projectPeople.askNobody')}</p>
      {inviters.length ? (
        <ul className="mt-1 flex flex-col gap-1">
          {inviters.map((p) => (
            <li key={p.email}>
              <a
                className="touch-link font-medium text-indigo-ink-700 underline hover:no-underline"
                href={mailto(p.email)}
              >
                {t('team.projectPeople.askWrite', { name: p.name || p.email })}
              </a>{' '}
              <span className="break-all text-slate-600">{p.email}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
