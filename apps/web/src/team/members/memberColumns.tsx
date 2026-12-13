import { type DataColumn } from '../../routes/ui.js';
import type { TFunction } from 'i18next';
import { statusOf, type Grant, type Member } from './model.js';
import { OpenCases } from './OpenCases.js';
import { StatusChip } from './StatusChip.js';
/**
 * The columns of the people's table. On a phone a card each: the name and e-mail, the status and
 * the roles; the open cases and the two-step sign-in under "More data".
 */
export function memberColumns({
  t,
  meId,
  passwords,
  projectName,
}: {
  t: TFunction;
  meId: string | undefined;
  passwords: boolean;
  projectName: Map<string, string>;
}): DataColumn<Member>[] {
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
            {m.id === meId ? (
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
      clamp: false,
      cell: (m) => {
        // Two roles in view, each whole (a long project name wraps rather than being cut at a
        // laptop's width); the others behind "+n", named in full.
        const first = m.memberships.slice(0, 2);
        const rest = m.memberships.slice(2);
        return m.memberships.length ? (
          <ul className={`flex flex-col ${m.status === 'deactivated' ? 'text-slate-500' : ''}`}>
            {first.map((g, i) => (
              <li key={i} className="flex min-w-0 items-start">
                <span className="min-w-0 max-w-[18rem] break-words">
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
      header: t('common.status'),
      card: 'status',
      maxWidth: '10rem',
      clamp: false,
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
  return columns;
}
