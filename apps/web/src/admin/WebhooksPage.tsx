import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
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
  DataTable,
  QueryState,
  PageHeader,
  type DataColumn,
} from '../routes/ui.js';
import { locale } from '../format.js';
import { useConfirm } from '../ui/confirm.js';
import { useNote } from '../i18n-messages.js';
import { useSaveMutation } from '../queries.js';

export const WEBHOOK_EVENTS = [
  'interview.submitted',
  'interview.status_changed',
  'case.status_changed',
  'export.ready',
] as const;

interface Endpoint {
  id: string;
  url: string;
  events: string[];
  projectId: string | null;
  enabled: boolean;
  disabledReason: string | null;
  lastWeek: Record<string, number>;
}
interface Delivery {
  id: string;
  event: string;
  status: string;
  attempt: number;
  statusCode: number | null;
  error: string | null;
  createdAt: string;
}

/** Outgoing webhooks: who is told when something happens, and how the telling went. */
export function WebhooksPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const me = useMe();
  // Who reads the activity log sees the webhooks, read only.
  const canManage = !!me.data?.permissions.includes('apikeys.manage');
  const list = useQuery({
    queryKey: ['webhooks', me.data?.tenantId],
    queryFn: () => api<Endpoint[]>('/webhooks'),
    enabled: !!me.data,
  });
  const projects = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<{ id: string; name: string }[]>('/projects'),
    enabled: !!me.data,
  });
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [log, setLog] = useState<Endpoint | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const act = useSaveMutation({
    mutationFn: (a: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }) =>
      api<{ secret?: string } | null>(a.path, { method: a.method, body: a.body }),
    onSuccess: async (r) => {
      if (r?.secret) setSecret(r.secret);
    },
    invalidate: [['webhooks']],
  });
  const projectName = (id: string | null) =>
    id
      ? (projects.data?.find((p) => p.id === id)?.name ?? id)
      : t('admin.webhooksPage.allProjects');

  const week = (e: Endpoint) =>
    t('admin.webhooksPage.lastWeek', {
      ok: e.lastWeek.delivered ?? 0,
      waiting: e.lastWeek.pending ?? 0,
      failed: e.lastWeek.failed ?? 0,
    });
  const stateOf = (e: Endpoint) =>
    e.enabled
      ? t('admin.webhooksPage.on')
      : `${t('admin.webhooksPage.off')}${e.disabledReason ? `: ${e.disabledReason}` : ''}`;
  // On a phone a card each: the address, whether it is on, its events, project and last week.
  const columns: DataColumn<Endpoint>[] = [
    {
      id: 'url',
      header: t('admin.webhooksPage.url'),
      sticky: 'start',
      maxWidth: '22rem',
      className: 'font-mono break-all',
      cell: (e) => e.url,
    },
    {
      id: 'events',
      header: t('admin.webhooksPage.eventsLabel'),
      title: (e) => e.events.map((v) => t(`admin.webhooksPage.events.${v}`)).join(', '),
      cell: (e) => (
        <ul className="flex flex-wrap gap-1">
          {e.events.map((v) => (
            <li
              key={v}
              className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-slate-700"
            >
              <span aria-hidden="true">{t(`admin.webhooksPage.eventShort.${v}`)}</span>
              <span className="sr-only">{t(`admin.webhooksPage.events.${v}`)}</span>
            </li>
          ))}
        </ul>
      ),
    },
    {
      id: 'project',
      header: t('admin.webhooksPage.project'),
      priority: 2,
      maxWidth: '14rem',
      cell: (e) => projectName(e.projectId),
    },
    {
      id: 'state',
      header: t('admin.webhooksPage.state'),
      card: 'status',
      maxWidth: '14rem',
      title: stateOf,
      cell: (e) => (
        <span
          className={`inline-block max-w-[14rem] truncate rounded-full px-2 py-0.5 align-middle text-xs font-semibold ${e.enabled ? 'bg-emerald-50 text-emerald-ink-800' : 'bg-slate-100 text-slate-700'}`}
        >
          {stateOf(e)}
        </span>
      ),
    },
    {
      id: 'week',
      header: t('admin.webhooksPage.lastWeekHead'),
      className: 'tabular-nums whitespace-nowrap',
      title: week,
      cell: (e) => (
        <>
          <span aria-hidden="true">
            <span className="text-emerald-ink-800">{e.lastWeek.delivered ?? 0}</span>
            {' · '}
            <span>{e.lastWeek.pending ?? 0}</span>
            {' · '}
            <span className={e.lastWeek.failed ? 'text-red-ink-800' : ''}>
              {e.lastWeek.failed ?? 0}
            </span>
          </span>
          <span className="sr-only">{week(e)}</span>
        </>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.webhooks')}
        aside={
          <InfoTip
            id="webhooks-intro"
            term={t('admin.webhooks')}
            text={t('admin.webhooksPage.intro')}
            align="start"
          />
        }
        actions={
          canManage ? (
            <Button onClick={() => setCreating(true)}>{t('admin.webhooksPage.add')}</Button>
          ) : (
            <ReadOnlyBadge id="webhooks-read-only" text={t('admin.webhooksPage.readOnly')} />
          )
        }
      />
      {act.isError ? <ErrorText>{t('admin.webhooksPage.error')}</ErrorText> : null}
      <QueryState query={list}>{null}</QueryState>
      {list.data && list.data.length === 0 ? (
        <Card>
          <p className="text-slate-600">{t('admin.webhooksPage.none')}</p>
        </Card>
      ) : null}
      {list.data?.length ? (
        <DataTable
          label={t('admin.webhooks')}
          rows={list.data}
          rowKey={(e) => e.id}
          rowLabel={(e) => e.url}
          rowProps={(e) => ({ 'data-webhook': e.url })}
          busy={list.isFetching}
          columns={columns}
          primaryAction={(e) => (
            <button type="button" className={smallBtn} onClick={() => setLog(e)}>
              {t('admin.webhooksPage.deliveries')}
            </button>
          )}
          moreLabel={(e) => t('admin.webhooksPage.actionsFor', { url: e.url })}
          moreActions={
            canManage
              ? (e) => [
                  {
                    type: 'item',
                    id: 'toggle',
                    label: e.enabled
                      ? t('admin.webhooksPage.disable')
                      : t('admin.webhooksPage.enable'),
                    onSelect: () =>
                      act.mutate({
                        path: `/webhooks/${e.id}`,
                        method: 'PATCH',
                        body: { enabled: !e.enabled },
                      }),
                  },
                  {
                    type: 'item',
                    id: 'test',
                    label: t('admin.webhooksPage.test'),
                    onSelect: () => act.mutate({ path: `/webhooks/${e.id}/test`, method: 'POST' }),
                  },
                  {
                    type: 'item',
                    id: 'rotate',
                    label: t('admin.webhooksPage.rotate'),
                    onSelect: async () => {
                      if (
                        await confirm({
                          message: t('admin.webhooksPage.confirmRotate'),
                          danger: true,
                        })
                      )
                        act.mutate({ path: `/webhooks/${e.id}/rotate-secret`, method: 'POST' });
                    },
                  },
                  { type: 'separator' },
                  {
                    type: 'item',
                    id: 'delete',
                    label: t('admin.webhooksPage.remove'),
                    onSelect: async () => {
                      if (
                        await confirm({
                          message: t('admin.webhooksPage.confirmDelete'),
                          danger: true,
                        })
                      )
                        act.mutate({ path: `/webhooks/${e.id}`, method: 'DELETE' });
                    },
                  },
                ]
              : undefined
          }
        />
      ) : null}
      {creating ? (
        <NewDialog
          projects={projects.data ?? []}
          onClose={() => setCreating(false)}
          onCreated={async (s) => {
            setCreating(false);
            setSecret(s);
            await refresh();
          }}
        />
      ) : null}
      {secret ? (
        <Dialog
          title={t('admin.webhooksPage.secretTitle')}
          onClose={() => setSecret(null)}
          footer={<Button onClick={() => setSecret(null)}>{t('admin.webhooksPage.done')}</Button>}
        >
          <div className="flex flex-col gap-4">
            <p role="status">{t('admin.webhooksPage.shownOnce')}</p>
            <code
              data-testid="webhook-secret"
              className="break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-sm"
            >
              {secret}
            </code>
          </div>
        </Dialog>
      ) : null}
      {log ? <LogDialog endpoint={log} canManage={canManage} onClose={() => setLog(null)} /> : null}
    </div>
  );
}

function NewDialog({
  projects,
  onClose,
  onCreated,
}: {
  projects: { id: string; name: string }[];
  onClose(): void;
  onCreated(secret: string): Promise<void>;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('https://');
  const [events, setEvents] = useState<string[]>(['interview.submitted']);
  const [projectId, setProjectId] = useState('');
  const create = useSaveMutation({
    mutationFn: () =>
      api<{ secret: string }>('/webhooks', {
        method: 'POST',
        body: { url, events, projectId: projectId || null },
        idempotent: true,
      }),
    onSuccess: (r) => onCreated(r.secret),
  });
  const toggle = (v: string) =>
    setEvents((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]));
  const formId = useId();
  return (
    <Drawer
      title={t('admin.webhooksPage.add')}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('admin.webhooksPage.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!events.length || create.isPending}>
            {t('admin.webhooksPage.create')}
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
          {t('admin.webhooksPage.url')}
          <input
            className={inputCls}
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium text-slate-700">
            {t('admin.webhooksPage.eventsLabel')}
          </legend>
          {WEBHOOK_EVENTS.map((v) => (
            <label key={v} className="flex items-center gap-2">
              <input type="checkbox" checked={events.includes(v)} onChange={() => toggle(v)} />
              {t(`admin.webhooksPage.events.${v}`)}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
          {t('admin.webhooksPage.project')}
          <select
            className={inputCls}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
          >
            <option value="">{t('admin.webhooksPage.allProjects')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {create.isError ? <ErrorText>{t('admin.webhooksPage.error')}</ErrorText> : null}
      </form>
    </Drawer>
  );
}

function LogDialog({
  endpoint,
  canManage,
  onClose,
}: {
  endpoint: Endpoint;
  canManage: boolean;
  onClose(): void;
}) {
  const { t, i18n } = useTranslation();
  const q = useQuery({
    queryKey: ['webhook-deliveries', endpoint.id],
    queryFn: () => api<Delivery[]>(`/webhooks/${endpoint.id}/deliveries`),
  });
  const [error, setError] = useNote();
  const again = useSaveMutation({
    onMutate: () => setError(null),
    mutationFn: (id: string) => api(`/webhooks/deliveries/${id}/redeliver`, { method: 'POST' }),
    invalidate: [['webhook-deliveries']],
    setNote: setError,
  });
  const when = new Intl.DateTimeFormat(locale(i18n.language), {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  return (
    <Dialog title={t('admin.webhooksPage.deliveries')} onClose={onClose} wide>
      <QueryState query={q}>{null}</QueryState>
      <ErrorText>{error}</ErrorText>
      <DataTable
        label={t('admin.webhooksPage.deliveries')}
        className=""
        rows={q.data ?? []}
        rowKey={(d) => d.id}
        rowLabel={(d) => `${d.event} · ${when.format(new Date(d.createdAt))}`}
        columns={[
          {
            id: 'when',
            header: t('admin.webhooksPage.when'),
            sticky: 'start',
            className: 'whitespace-nowrap',
            cell: (d) => when.format(new Date(d.createdAt)),
          },
          { id: 'event', header: t('admin.webhooksPage.event'), cell: (d) => d.event },
          {
            id: 'state',
            header: t('admin.webhooksPage.state'),
            card: 'status',
            maxWidth: '16rem',
            cell: (d) =>
              `${t(`admin.webhooksPage.status.${d.status}`)}${d.statusCode ? ` (${d.statusCode})` : d.error ? ` (${d.error})` : ''}`,
          },
          {
            id: 'attempts',
            header: t('admin.webhooksPage.attempts'),
            align: 'end',
            cell: (d) => d.attempt,
          },
        ]}
        primaryAction={
          canManage
            ? (d) => (
                <button type="button" className={smallBtn} onClick={() => again.mutate(d.id)}>
                  {t('admin.webhooksPage.redeliver')}
                </button>
              )
            : undefined
        }
      />
    </Dialog>
  );
}
