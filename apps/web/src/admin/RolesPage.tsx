import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SENSITIVE_PERMISSIONS, type Permission } from '@wansurvey/schema';
import { Fragment, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Dialog } from '../designer/Dialog.js';
import { inputCls, smallBtn } from '../designer/fields.js';
import { useMe } from '../routes/AppLayout.js';
import { useMedia } from '../routes/SideDrawer.js';
import { InfoTip } from '../cases/samplingControls.js';
import { Button, Card, ErrorText, PageHeader } from '../routes/ui.js';
import { PERMISSION_AREAS, permKey, type RolesView } from './permissions.js';

const isSensitive = (p: string) => SENSITIVE_PERMISSIONS.includes(p as Permission);

/** What the draft changes against what is saved: each role's given and taken permissions. */
export function draftChanges(
  saved: RolesView['roles'],
  draft: Record<string, string[]>,
): { role: string; given: string[]; taken: string[] }[] {
  return saved
    .filter((r) => r.editable)
    .map((r) => {
      const next = draft[r.role] ?? r.permissions;
      return {
        role: r.role,
        given: next.filter((p) => !r.permissions.includes(p)),
        taken: r.permissions.filter((p) => !next.includes(p)),
      };
    })
    .filter((c) => c.given.length || c.taken.length);
}

/**
 * What each role may do in the organisation: a matrix of permissions by role, grouped by area
 * in rows that fold (folded, each role's count in the area). The row of role names stays at the
 * top and the permission names at the left while the matrix scrolls. Owners and administrators
 * keep everything; the other roles can be adjusted, and a role can go back to its defaults.
 *
 * Under 1024 px (a phone, a tablet: seven columns of roles do not fit) one role at a time: a
 * "Role" picker and that role's permissions as switches, by area (docs/ui-patterns.md, "Roles:
 * one role at a time"). The draft, the folded areas and the confirmation are the same.
 */
export function RolesPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const view = useQuery({
    queryKey: ['tenant-roles', me.data?.tenantId],
    queryFn: () => api<RolesView>('/tenant/roles'),
    enabled: !!me.data,
  });
  const [draft, setDraft] = useState<Record<string, string[]> | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // The areas unfolded; folded, an area's row says how many of its permissions each role has.
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // The matrix does not fit under 1024 px: one role at a time, chosen here.
  const oneRole = useMedia('(max-width: 1023px)');
  const [picked, setPicked] = useState<string | null>(null);
  // How many people hold each role, for the confirmation (only for who may see the people).
  const people = useQuery({
    queryKey: ['team', me.data?.tenantId],
    queryFn: () => api<{ status: string; memberships: { role: string }[] }[]>('/users'),
    enabled: !!me.data?.permissions.includes('users.read'),
  });
  const holders = (role: string) =>
    people.data?.filter(
      (m) => m.status !== 'deactivated' && m.memberships.some((g) => g.role === role),
    ).length;
  useEffect(() => {
    if (view.data && !draft)
      setDraft(
        Object.fromEntries(
          view.data.roles.filter((r) => r.editable).map((r) => [r.role, r.permissions]),
        ),
      );
  }, [view.data, draft]);
  const save = useMutation({
    mutationFn: () =>
      api<RolesView>('/tenant/roles', { method: 'PUT', body: { overrides: draft ?? {} } }),
    onSuccess: async (next) => {
      qc.setQueryData(['tenant-roles', me.data?.tenantId], next);
      setDraft(
        Object.fromEntries(
          next.roles.filter((r) => r.editable).map((r) => [r.role, r.permissions]),
        ),
      );
      setSaved(true);
      setConfirming(false);
      // One's own permissions may have changed.
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const data = view.data;
  const changes = data && draft ? draftChanges(data.roles, draft) : [];
  const unsaved = changes.reduce((n, c) => n + c.given.length + c.taken.length, 0);
  // On a narrow screen one role shows: the one picked, else the first that can be adjusted.
  const shownRole =
    data && (data.roles.find((r) => r.role === picked) ?? firstEditable(data.roles));
  const roleName = (r: string) => t(`team.roleNames.${r}`);
  const toggle = (role: string, p: string, on: boolean) => {
    setSaved(false);
    setDraft((d) => {
      const list = d?.[role] ?? [];
      return { ...d, [role]: on ? [...list, p] : list.filter((x) => x !== p) };
    });
  };

  const isOn = (r: RoleRow, p: string) =>
    r.editable ? !!draft?.[r.role]?.includes(p) : r.permissions.includes(p);
  const atDefaults = (r: RoleRow) =>
    (draft?.[r.role] ?? []).length === r.defaults.length &&
    r.defaults.every((p) => draft?.[r.role]?.includes(p));
  const resetRole = (r: RoleRow) => {
    setSaved(false);
    setDraft({ ...draft, [r.role]: r.defaults });
  };
  const allOpen = open.size === PERMISSION_AREAS.length;
  const flip = (area: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(area)) n.delete(area);
      else n.add(area);
      return n;
    });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.roles')}
        aside={
          <InfoTip
            id="roles-intro"
            term={t('admin.roles')}
            text={t('admin.rolesPage.intro')}
            align="start"
          />
        }
      />
      <Card className="flex flex-col gap-3 p-4!">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              setOpen(allOpen ? new Set() : new Set(PERMISSION_AREAS.map((a) => a.area)))
            }
          >
            {allOpen ? t('admin.rolesPage.collapseAll') : t('admin.rolesPage.expandAll')}
          </button>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {unsaved ? (
              <span className="text-sm font-medium text-amber-ink-800" data-testid="roles-unsaved">
                {t('admin.rolesPage.unsaved', { count: unsaved })}
              </span>
            ) : null}
            <p role="status" className="text-sm text-emerald-ink-800 empty:hidden">
              {saved ? t('admin.rolesPage.saved') : null}
            </p>
            <button
              type="button"
              className={smallBtn}
              disabled={!data}
              onClick={() => {
                setSaved(false);
                setDraft(
                  Object.fromEntries(
                    (data?.roles ?? []).filter((r) => r.editable).map((r) => [r.role, r.defaults]),
                  ),
                );
              }}
            >
              {t('admin.rolesPage.reset')}
            </button>
            <Button
              size="sm"
              disabled={!draft || save.isPending}
              onClick={() => {
                setSaved(false);
                save.reset();
                setConfirming(true);
              }}
            >
              {t('admin.rolesPage.save')}
            </Button>
          </div>
        </div>
        {save.isError && !confirming ? <ErrorText>{t('admin.rolesPage.error')}</ErrorText> : null}
        {data && draft && oneRole && shownRole ? (
          <OneRole
            roles={data.roles}
            reserved={data.reserved}
            role={shownRole}
            onPick={setPicked}
            open={open}
            onFlip={flip}
            isOn={isOn}
            atDefaults={atDefaults}
            onReset={resetRole}
            onToggle={toggle}
          />
        ) : data && draft ? (
          // Scrolls on its own, both ways, so the row of role names stays at the top and the
          // permission names at the left.
          <div
            role="region"
            aria-label={t('admin.roles')}
            tabIndex={0}
            className="relative max-h-[calc(100dvh-11rem)] min-h-64 overflow-auto rounded-md border border-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <table
              className="w-full min-w-[48rem] border-separate border-spacing-0 text-left text-sm"
              data-testid="roles-matrix"
            >
              <thead>
                <tr className="align-bottom">
                  <th className="sticky left-0 top-0 z-30 border-b border-slate-200 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {t('admin.rolesPage.permission')}
                  </th>
                  {data.roles.map((r) => (
                    <th
                      key={r.role}
                      title={roleName(r.role)}
                      className="sticky top-0 z-20 whitespace-nowrap border-b border-slate-200 bg-white px-2 py-2 text-center"
                    >
                      {/* Short on screen, so the header keeps to one line; read in full. */}
                      <div aria-hidden="true" className="text-xs font-semibold leading-tight">
                        {t(`admin.rolesPage.roleShort.${r.role}`, {
                          defaultValue: roleName(r.role),
                        })}
                      </div>
                      <span className="sr-only">{roleName(r.role)}</span>
                      {r.editable ? (
                        <button
                          type="button"
                          className="text-xs font-medium text-indigo-ink-700 hover:underline disabled:invisible"
                          aria-label={t('admin.rolesPage.resetRole', { role: roleName(r.role) })}
                          disabled={atDefaults(r)}
                          onClick={() => resetRole(r)}
                        >
                          {t('admin.rolesPage.resetShort')}
                        </button>
                      ) : (
                        <div className="text-xs text-slate-500">{t('admin.rolesPage.fixed')}</div>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              {PERMISSION_AREAS.map(({ area, permissions }) => {
                const shown = open.has(area);
                const body = `roles-area-${area}`;
                return (
                  <Fragment key={area}>
                    <tbody data-area={area}>
                      <tr>
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-b border-slate-200 bg-slate-50 p-0"
                        >
                          <button
                            type="button"
                            aria-expanded={shown}
                            aria-controls={body}
                            className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-700 hover:text-indigo-ink-700"
                            onClick={() => flip(area)}
                          >
                            <span aria-hidden="true" className="w-3">
                              {shown ? '▾' : '▸'}
                            </span>
                            {t(`admin.permAreas.${area}`)}
                            <span className="font-normal normal-case tracking-normal text-slate-500">
                              · {t('admin.rolesPage.areaSize', { count: permissions.length })}
                            </span>
                          </button>
                        </th>
                        {data.roles.map((r) => {
                          const on = permissions.filter((p) => isOn(r, p)).length;
                          const changed =
                            r.editable &&
                            permissions.some((p) => isOn(r, p) !== r.defaults.includes(p));
                          return (
                            <td
                              key={r.role}
                              className={`border-b border-slate-200 px-2 py-2 text-center text-xs tabular-nums text-slate-600 ${changed ? 'bg-amber-50' : 'bg-slate-50'}`}
                              title={changed ? t('admin.rolesPage.changed') : undefined}
                            >
                              <span aria-hidden="true">
                                {on}/{permissions.length}
                              </span>
                              <span className="sr-only">
                                {t('admin.rolesPage.areaCount', {
                                  role: roleName(r.role),
                                  on,
                                  total: permissions.length,
                                })}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                    <tbody id={body} hidden={!shown}>
                      {permissions.map((p) => {
                        const reserved = data.reserved.includes(p);
                        return (
                          <tr key={p} data-permission={p}>
                            <th
                              scope="row"
                              className="sticky left-0 z-10 min-w-[14rem] border-b border-slate-100 bg-white py-1.5 pl-8 pr-4 font-normal"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                {t(permKey(p))}
                                {isSensitive(p) ? <SensitiveMark /> : null}
                              </span>
                              {reserved ? (
                                <span className="block text-xs text-slate-500">
                                  {t('admin.rolesPage.reserved')}
                                </span>
                              ) : null}
                            </th>
                            {data.roles.map((r) => {
                              const on = isOn(r, p);
                              const changed = r.editable && on !== r.defaults.includes(p);
                              // Every role sees its organisation; reserved ones stay with admins.
                              const locked = !r.editable || reserved || p === 'tenant.read';
                              return (
                                <td
                                  key={r.role}
                                  className={`border-b border-slate-100 p-0 text-center ${changed ? 'bg-amber-50' : ''}`}
                                  title={changed ? t('admin.rolesPage.changed') : undefined}
                                >
                                  {locked && !on ? (
                                    <span className="text-slate-300">
                                      <span aria-hidden="true">—</span>
                                      <span className="sr-only">
                                        {t('admin.rolesPage.notApplicable')}
                                      </span>
                                    </span>
                                  ) : (
                                    // The whole cell is the target (44 px), not only the 16 px box.
                                    <label
                                      className={`flex min-h-11 min-w-11 items-center justify-center px-2 py-1.5 ${locked ? '' : 'cursor-pointer hover:bg-indigo-50'}`}
                                    >
                                      <input
                                        type="checkbox"
                                        className="h-4 w-4"
                                        checked={on}
                                        disabled={locked}
                                        aria-label={`${t('admin.rolesPage.allow', {
                                          role: roleName(r.role),
                                          permission: t(permKey(p)),
                                        })}${changed ? ` (${t('admin.rolesPage.changedShort')})` : ''}`}
                                        onChange={(e) => toggle(r.role, p, e.target.checked)}
                                      />
                                    </label>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </Fragment>
                );
              })}
            </table>
          </div>
        ) : (
          <div aria-busy="true" className="h-40" />
        )}
        <p className="flex items-start gap-2 text-xs text-slate-600">
          <SensitiveMark />
          {t('admin.rolesPage.sensitiveLegend')}
        </p>
      </Card>
      {confirming ? (
        <Dialog
          title={t('admin.rolesPage.confirmTitle')}
          onClose={() => setConfirming(false)}
          stackFooter
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                {t('admin.rolesPage.cancel')}
              </Button>
              {changes.length ? (
                <Button disabled={save.isPending} onClick={() => save.mutate()}>
                  {t('admin.rolesPage.confirm')}
                </Button>
              ) : null}
            </>
          }
        >
          <div className="flex flex-col gap-4" data-testid="roles-confirm">
            {changes.length ? (
              <>
                <p className="text-sm text-slate-700">{t('admin.rolesPage.confirmIntro')}</p>
                {changes.map((c) => {
                  const n = holders(c.role);
                  return (
                    <section key={c.role} data-role={c.role} className="flex flex-col gap-1">
                      <h3 className="font-semibold">{roleName(c.role)}</h3>
                      {n === undefined ? null : (
                        <p className="text-xs text-slate-600">
                          {t('admin.rolesPage.people', { count: n })}
                        </p>
                      )}
                      <ul className="flex flex-col gap-1 text-sm">
                        {c.given.map((p) => (
                          <li key={p} data-given={p}>
                            <span className="inline-flex items-center gap-1.5">
                              <span className="font-medium text-emerald-ink-800">
                                + {t('admin.rolesPage.given')}:
                              </span>
                              {t(permKey(p))}
                              {isSensitive(p) ? <SensitiveMark /> : null}
                            </span>
                            {isSensitive(p) ? (
                              <span className="block text-xs text-amber-ink-800">
                                {c.role === 'client_viewer' && p === 'pii.view'
                                  ? t('admin.rolesPage.clientPii')
                                  : t('admin.rolesPage.sensitiveGiven')}
                              </span>
                            ) : null}
                          </li>
                        ))}
                        {c.taken.map((p) => (
                          <li key={p} data-taken={p}>
                            <span className="font-medium text-red-ink-800">
                              − {t('admin.rolesPage.taken')}:
                            </span>{' '}
                            {t(permKey(p))}
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </>
            ) : (
              <p className="text-sm text-slate-700">{t('admin.rolesPage.nothing')}</p>
            )}
            {save.isError ? <ErrorText>{t('admin.rolesPage.error')}</ErrorText> : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

type RoleRow = RolesView['roles'][number];

/** The role shown first on a narrow screen: the first that can be adjusted. */
const firstEditable = (roles: RoleRow[]) => roles.find((r) => r.editable) ?? roles[0];

/** A tick box drawn as a switch (44 × 24 px, indigo when on). */
const switchCls =
  'relative h-6 w-11 flex-none cursor-pointer appearance-none rounded-full bg-slate-300 transition-colors before:absolute before:top-0.5 before:left-0.5 before:h-5 before:w-5 before:rounded-full before:bg-white before:shadow before:transition-transform checked:bg-indigo-600 checked:before:translate-x-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

/**
 * One role at a time (under 1024 px): the role picker, then its permissions by area as
 * switches. The areas fold as in the matrix, each saying how many of its permissions the role
 * has; a switch's row is its target.
 */
function OneRole({
  roles,
  reserved,
  role: r,
  onPick,
  open,
  onFlip,
  isOn,
  atDefaults,
  onReset,
  onToggle,
}: {
  roles: RoleRow[];
  reserved: string[];
  role: RoleRow;
  onPick(role: string): void;
  open: ReadonlySet<string>;
  onFlip(area: string): void;
  isOn(r: RoleRow, p: string): boolean;
  atDefaults(r: RoleRow): boolean;
  onReset(r: RoleRow): void;
  onToggle(role: string, p: string, on: boolean): void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const roleName = (x: string) => t(`team.roleNames.${x}`);
  return (
    <div className="flex flex-col gap-3" data-testid="roles-by-role" data-role={r.role}>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-role`} className="text-sm font-semibold text-slate-700">
          {t('admin.rolesPage.role')}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <select
            id={`${id}-role`}
            className={`${inputCls} min-h-11 min-w-0 flex-1 basis-56 py-2 text-base font-semibold`}
            aria-describedby={`${id}-hint`}
            value={r.role}
            onChange={(e) => onPick(e.target.value)}
          >
            {roles.map((x) => (
              <option key={x.role} value={x.role}>
                {x.editable
                  ? roleName(x.role)
                  : t('admin.rolesPage.roleFixed', { role: roleName(x.role) })}
              </option>
            ))}
          </select>
          {r.editable ? (
            <button
              type="button"
              className={`${smallBtn} min-h-11`}
              disabled={atDefaults(r)}
              aria-label={t('admin.rolesPage.resetRole', { role: roleName(r.role) })}
              onClick={() => onReset(r)}
            >
              {t('admin.rolesPage.resetShort')}
            </button>
          ) : null}
        </div>
        <p id={`${id}-hint`} className="text-xs text-slate-600">
          {r.editable ? t('admin.rolesPage.byRoleHint') : t('admin.rolesPage.fixedHint')}
        </p>
      </div>
      <div className="overflow-hidden rounded-md border border-slate-200">
        {PERMISSION_AREAS.map(({ area, permissions }) => {
          const shown = open.has(area);
          const body = `${id}-area-${area}`;
          const on = permissions.filter((p) => isOn(r, p)).length;
          const changed =
            r.editable && permissions.some((p) => isOn(r, p) !== r.defaults.includes(p));
          return (
            <section
              key={area}
              data-area={area}
              className="border-b border-slate-200 last:border-b-0"
            >
              <h3>
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-controls={body}
                  title={changed ? t('admin.rolesPage.changed') : undefined}
                  className={`flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold tracking-wide text-slate-700 uppercase hover:text-indigo-ink-700 ${changed ? 'bg-amber-50' : 'bg-slate-50'}`}
                  onClick={() => onFlip(area)}
                >
                  <span aria-hidden="true" className="w-3 flex-none">
                    {shown ? '▾' : '▸'}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{t(`admin.permAreas.${area}`)}</span>
                  <span className="flex-none font-normal tracking-normal text-slate-600 tabular-nums">
                    <span aria-hidden="true">
                      {on}/{permissions.length}
                    </span>
                    <span className="sr-only">
                      {t('admin.rolesPage.areaCount', {
                        role: roleName(r.role),
                        on,
                        total: permissions.length,
                      })}
                    </span>
                  </span>
                </button>
              </h3>
              <ul id={body} hidden={!shown}>
                {permissions.map((p) => {
                  const isReserved = reserved.includes(p);
                  const value = isOn(r, p);
                  const diff = r.editable && value !== r.defaults.includes(p);
                  // Every role sees its organisation; reserved ones stay with admins.
                  const locked = !r.editable || isReserved || p === 'tenant.read';
                  return (
                    <li
                      key={p}
                      data-permission={p}
                      className={`border-t border-slate-100 ${diff ? 'bg-amber-50' : 'bg-white'}`}
                      title={diff ? t('admin.rolesPage.changed') : undefined}
                    >
                      <label
                        className={`flex min-h-11 items-center gap-3 py-1.5 pr-3 pl-8 text-sm ${locked ? '' : 'cursor-pointer hover:bg-indigo-50'}`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="inline-flex flex-wrap items-center gap-1.5 break-words">
                            {t(permKey(p))}
                            {isSensitive(p) ? <SensitiveMark /> : null}
                          </span>
                          {isReserved ? (
                            <span className="block text-xs text-slate-500">
                              {t('admin.rolesPage.reserved')}
                            </span>
                          ) : locked && !value ? (
                            <span className="block text-xs text-slate-500">
                              {t('admin.rolesPage.notApplicable')}
                            </span>
                          ) : null}
                        </span>
                        <input
                          type="checkbox"
                          role="switch"
                          className={switchCls}
                          checked={value}
                          disabled={locked}
                          aria-label={`${t('admin.rolesPage.allow', {
                            role: roleName(r.role),
                            permission: t(permKey(p)),
                          })}${diff ? ` (${t('admin.rolesPage.changedShort')})` : ''}`}
                          onChange={(e) => onToggle(r.role, p, e.target.checked)}
                        />
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** The mark of a sensitive permission: an icon with its name for screen readers. */
function SensitiveMark() {
  const { t } = useTranslation();
  return (
    <span
      className="inline-flex flex-none items-center rounded-full bg-amber-100 px-1.5 text-xs font-semibold text-amber-ink-900"
      title={t('admin.rolesPage.sensitive')}
    >
      <span aria-hidden="true">!</span>
      <span className="sr-only">{t('admin.rolesPage.sensitive')}</span>
    </span>
  );
}
