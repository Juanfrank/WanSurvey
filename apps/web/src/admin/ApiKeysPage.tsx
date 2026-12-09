import { useQuery, useQueryClient } from '@tanstack/react-query';
import { API_KEY_MAX_DAYS, API_KEY_SCOPES } from '@wansurvey/schema';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { clipboard } from '../browser.js';
import { Dialog } from '../ui/Dialog.js';
import { inputCls, smallBtn } from '../ui/fields.js';
import { useMe } from '../routes/AppLayout.js';
import { InfoTip } from '../cases/samplingControls.js';
import { ReadOnlyBadge } from './ReadOnlyBadge.js';
import {
  Button,
  Card,
  Drawer,
  ErrorText,
  QueryState,
  PageHeader,
  DataTable,
  type DataColumn,
} from '../routes/ui.js';
import { wordsLocale } from '../format.js';
import { useSaveMutation } from '../queries.js';

interface Key {
  id: string;
  name: string;
  keyId: string;
  scopes: string[];
  projectId: string | null;
  allowedIps: string[];
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Keys of the integration API: created once, shown once, revoked at will. Whoever reads the
 * activity log without managing the keys sees them read only.
 */
/**
 * A scope's key among the words: the API names them `area:read`, and i18next would take the
 * part before ':' for a namespace (every scope showed «read»), so the words say `area_read`.
 */
export const scopeKey = (scope: string) => scope.replace(':', '_');

export function ApiKeysPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const canManage = !!me.data?.permissions.includes('apikeys.manage');
  const keys = useQuery({
    queryKey: ['api-keys', me.data?.tenantId],
    queryFn: () => api<Key[]>('/api-keys'),
    enabled: !!me.data,
  });
  const projects = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<{ id: string; name: string }[]>('/projects'),
    enabled: !!me.data,
  });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<Key | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['api-keys'] });
  const revoke = useSaveMutation({
    mutationFn: (k: Key) => api(`/api-keys/${k.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setRevoking(null);
    },
    invalidate: [['api-keys']],
  });
  const when = new Intl.DateTimeFormat(wordsLocale(i18n.language), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const state = (k: Key) =>
    k.revokedAt
      ? t('admin.apiKeysPage.revoked')
      : new Date(k.expiresAt) <= new Date()
        ? t('admin.apiKeysPage.expired')
        : t('admin.apiKeysPage.active');
  const projectName = (id: string | null) =>
    id ? (projects.data?.find((p) => p.id === id)?.name ?? id) : t('admin.apiKeysPage.allProjects');

  // On a phone a card each: the name and its key, the state, what it reads and its project.
  const columns: DataColumn<Key>[] = [
    {
      id: 'name',
      header: t('admin.apiKeysPage.name'),
      sticky: 'start',
      title: (k) => `${k.name} · wsk_${k.keyId}_…`,
      // The name on its line and the key's start under it (beside it, it squeezed the name
      // into two lines).
      cell: (k) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-medium break-words">{k.name}</span>
          <span className="font-mono text-xs font-normal whitespace-nowrap text-slate-500">
            wsk_{k.keyId}_…
          </span>
        </span>
      ),
    },
    {
      id: 'scopes',
      header: t('admin.apiKeysPage.scopes'),
      title: (k) =>
        k.scopes.map((s) => t(`admin.apiKeysPage.scopeNames.${scopeKey(s)}`)).join(', '),
      cell: (k) => (
        <ul className="flex flex-wrap gap-1">
          {k.scopes.map((s) => (
            <li
              key={s}
              className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-slate-700"
            >
              <span aria-hidden="true">{t(`admin.apiKeysPage.scopeShort.${scopeKey(s)}`)}</span>
              <span className="sr-only">{t(`admin.apiKeysPage.scopeNames.${scopeKey(s)}`)}</span>
            </li>
          ))}
        </ul>
      ),
    },
    {
      id: 'project',
      header: t('admin.apiKeysPage.project'),
      maxWidth: '14rem',
      className: 'min-w-[9rem]',
      cell: (k) => projectName(k.projectId),
    },
    {
      id: 'expires',
      header: t('admin.apiKeysPage.expires'),
      priority: 2,
      className: 'whitespace-nowrap',
      cell: (k) => when.format(new Date(k.expiresAt)),
    },
    {
      id: 'lastUsed',
      header: t('admin.apiKeysPage.lastUsed'),
      priority: 3,
      className: 'whitespace-nowrap',
      cell: (k) =>
        k.lastUsedAt ? when.format(new Date(k.lastUsedAt)) : t('admin.apiKeysPage.never'),
    },
    {
      id: 'status',
      header: t('admin.apiKeysPage.status'),
      card: 'status',
      className: 'whitespace-nowrap',
      cell: (k) => (
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${k.revokedAt || new Date(k.expiresAt) <= new Date() ? 'bg-slate-100 text-slate-700' : 'bg-emerald-50 text-emerald-ink-800'}`}
        >
          {state(k)}
        </span>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.apiKeys')}
        aside={
          <InfoTip
            id="api-keys-intro"
            term={t('admin.apiKeys')}
            text={t('admin.apiKeysPage.intro')}
            align="start"
          />
        }
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>{t('admin.apiKeysPage.add')}</Button>
          ) : (
            <ReadOnlyBadge id="api-keys-read-only" text={t('admin.apiKeysPage.readOnly')} />
          )
        }
      />
      <QueryState query={keys}>{null}</QueryState>
      {keys.data && keys.data.length === 0 ? (
        <Card>
          <p className="text-slate-600">{t('admin.apiKeysPage.none')}</p>
        </Card>
      ) : null}
      {keys.data?.length ? (
        <DataTable
          label={t('admin.apiKeys')}
          data-testid="api-keys"
          rows={keys.data}
          rowKey={(k) => k.id}
          rowLabel={(k) => k.name}
          rowProps={(k) => ({ 'data-key': k.name })}
          busy={keys.isFetching}
          columns={columns}
          primaryAction={
            canManage
              ? (k) =>
                  k.revokedAt ? null : (
                    <button
                      type="button"
                      className={smallBtn}
                      aria-label={t('admin.apiKeysPage.revokeName', { name: k.name })}
                      onClick={() => {
                        revoke.reset();
                        setRevoking(k);
                      }}
                    >
                      {t('admin.apiKeysPage.revoke')}
                    </button>
                  )
              : undefined
          }
        />
      ) : null}
      {creating ? (
        <NewKeyDialog
          projects={projects.data ?? []}
          onClose={() => setCreating(false)}
          onCreated={async (key) => {
            setCreating(false);
            setCreated(key);
            await refresh();
          }}
        />
      ) : null}
      {revoking ? (
        <Dialog
          title={t('admin.apiKeysPage.revokeTitle', { name: revoking.name })}
          onClose={() => setRevoking(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRevoking(null)}>
                {t('admin.apiKeysPage.cancel')}
              </Button>
              <Button disabled={revoke.isPending} onClick={() => revoke.mutate(revoking)}>
                {t('admin.apiKeysPage.revokeConfirm')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <p className="text-sm text-slate-700">{t('admin.apiKeysPage.revokeBody')}</p>
            {revoke.isError ? <ErrorText>{t('admin.apiKeysPage.error')}</ErrorText> : null}
          </div>
        </Dialog>
      ) : null}
      {created ? (
        <Dialog
          title={t('admin.apiKeysPage.add')}
          onClose={() => setCreated(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => void clipboard()?.writeText(created)}>
                {t('admin.apiKeysPage.copy')}
              </Button>
              <Button onClick={() => setCreated(null)}>{t('admin.apiKeysPage.done')}</Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <p role="status">{t('admin.apiKeysPage.shownOnce')}</p>
            <code
              data-testid="new-api-key"
              className="break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-sm"
            >
              {created}
            </code>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

function NewKeyDialog({
  projects,
  onClose,
  onCreated,
}: {
  projects: { id: string; name: string }[];
  onClose(): void;
  onCreated(key: string): Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['projects:read', 'cases:read']);
  const [projectId, setProjectId] = useState('');
  const [expires, setExpires] = useState(day(new Date(Date.now() + 90 * 86_400_000)));
  const [ips, setIps] = useState('');
  const create = useSaveMutation({
    mutationFn: () =>
      api<{ key: string }>('/api-keys', {
        method: 'POST',
        idempotent: true,
        body: {
          name,
          scopes,
          projectId: projectId || null,
          // The end of that day, in the viewer's time zone.
          expiresAt: new Date(`${expires}T23:59:59`).toISOString(),
          allowedIps: ips
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: (r) => onCreated(r.key),
  });
  const max = day(new Date(Date.now() + (API_KEY_MAX_DAYS - 1) * 86_400_000));
  const toggle = (s: string) =>
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const formId = useId();

  return (
    <Drawer
      title={t('admin.apiKeysPage.add')}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('admin.apiKeysPage.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!name.trim() || !scopes.length || create.isPending}
          >
            {t('admin.apiKeysPage.create')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
          {t('admin.apiKeysPage.name')}
          <input
            className={inputCls}
            required
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-slate-700">
            {t('admin.apiKeysPage.scopes')}
          </legend>
          {API_KEY_SCOPES.map((s) => (
            <label key={s} className="flex items-center gap-2">
              <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggle(s)} />
              {t(`admin.apiKeysPage.scopeNames.${scopeKey(s)}`)}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
          {t('admin.apiKeysPage.project')}
          <select
            className={inputCls}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">{t('admin.apiKeysPage.allProjects')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
          {t('admin.apiKeysPage.expires')}
          <input
            type="date"
            className={inputCls}
            required
            min={day(new Date(Date.now() + 86_400_000))}
            max={max}
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
          {t('admin.apiKeysPage.ips')}
          <textarea
            className={inputCls}
            rows={3}
            value={ips}
            onChange={(e) => setIps(e.target.value)}
          />
        </label>
        {create.isError ? <ErrorText>{t('admin.apiKeysPage.error')}</ErrorText> : null}
      </form>
    </Drawer>
  );
}
