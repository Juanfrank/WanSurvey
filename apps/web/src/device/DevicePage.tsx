import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { FoldedHelp, smallBtn } from '../ui/fields.js';
import { InfoTip } from '../cases/samplingControls.js';
import { dateTime, dateTimePlain } from '../format.js';
import { dispositionLabel, useNote, type Note } from '../i18n-messages.js';
import {
  deviceState,
  downloadCases,
  isOffline,
  noteCaseDetails,
  recordVisit,
  rememberProject,
  returnCases,
  startOnDevice,
  syncDevice,
  type SyncReport,
} from '../interview/device.js';
import { keepStorage, unsentVisits, type DeviceCase } from '../interview/store.js';
import { fieldLabel } from '../interview/side.js';
import type { VisitInput } from '../interview/visits.js';
import { VisitDialog } from './VisitDialog.js';
import { DeviceGuide } from './DeviceGuide.js';
import { useConfirm } from '../ui/confirm.js';
import { ShowMoreButton, useShowMore } from '../routes/ShowMore.js';
import {
  Badge,
  Button,
  Card,
  DataTable,
  PageHeader,
  type DataColumn,
  type Tone,
} from '../routes/ui.js';
import { CloudIcon, tone, useOnline } from './status.js';
import { readyToDownload, StorageNotice, useStorageProtection } from './storage.js';
import { useProject } from '../queries.js';

interface CaseRow {
  id: string;
  externalId: string;
  status: string;
  sample: Record<string, unknown>;
  checkedOutAt: string | null;
  priority: number;
  assignedAt?: string | null;
  /** When it expires by the project's deadline; null: it has none. */
  dueAt?: string | null;
}

/** The colour of a case's state on this device: ready to start, under way, to send, sent. */
const statusTone: Record<DeviceCase['status'], Tone> = {
  ready: 'success',
  started: 'warning',
  queued: 'info',
  done: 'neutral',
};

const SYNC_EVERY_MS = 30_000;
/** A last sync older than this is pointed out: work may be waiting and cases may change. */
const STALE_SYNC_HOURS = 24;

/** How long ago, in the interface language ("2 days ago"). */
function ago(language: string, at: string, now = Date.now()) {
  const hours = Math.round((now - Date.parse(at)) / 3_600_000);
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  return hours < 48 ? rtf.format(-hours, 'hour') : rtf.format(-Math.round(hours / 24), 'day');
}

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
}

/** Sample columns that name where a case is, smallest first, in English or Spanish. */
const PLACE_FIELDS = [
  'district',
  'distrito',
  'sector',
  'barrio',
  'city',
  'ciudad',
  'municipio',
  'province',
  'provincia',
  'region',
];
/** What a personal value the interviewer may not see is sent as. */
const MASK = '•••';

const place = (c: { sample?: Record<string, unknown>; context?: Record<string, unknown> }) => {
  const sample = c.sample ?? (c.context?.case as Record<string, unknown> | undefined) ?? {};
  // Matched whatever the case of the column's name ("Ciudad", "CITY").
  const byName = new Map(Object.entries(sample).map(([k, v]) => [k.toLowerCase(), v]));
  return [...new Set(PLACE_FIELDS.map((k) => byName.get(k)))]
    .filter((v) => (typeof v === 'string' && v.trim() && v !== MASK) || typeof v === 'number')
    .join(', ');
};

/**
 * What the interviewer needs to find the household with no connection: the case's addresses
 * and the personal fields the project marks as needed in the field (Settings › To reach the
 * household), then the place. They come with the downloaded case as this interviewer may see
 * them (the server masks what they may not, and those are left out here), so nothing more is
 * shown than the interview itself shows.
 */
export function toReach(c: Pick<DeviceCase, 'context'>, t: TFunction) {
  const ctx = c.context as {
    case?: Record<string, unknown>;
    fieldwork?: string[];
    addresses?: { value: string; label: string | null }[];
  };
  const seen = (v: unknown): v is string | number =>
    (typeof v === 'string' && !!v.trim() && v !== MASK) || typeof v === 'number';
  const lines: { label: string; value: string }[] = [];
  for (const a of ctx.addresses ?? [])
    if (seen(a.value)) lines.push({ label: a.label ?? t('interview.address'), value: a.value });
  for (const k of ctx.fieldwork ?? []) {
    const v = ctx.case?.[k];
    if (seen(v)) lines.push({ label: fieldLabel(t, k), value: String(v) });
  }
  const where = place(c);
  if (where) lines.push({ label: t('device.place'), value: where });
  return lines;
}

/**
 * Offline work on this device (D1–D3): download cases, interview with no connection, and send
 * everything back when online (automatically, or with "Sync now"). Works from the device's
 * own copy when there is no connection.
 */
/**
 * What a sync did, said as it happened: interviews sent, and finished cases that left the device
 * because the server has them. An interview sent online leaves nothing to send, and its case
 * then leaves the device; "0 interviews sent, 1 cases returned" read like a failure.
 */
export function syncNote(
  r: Pick<SyncReport, 'submitted' | 'checkedIn'> &
    Partial<Pick<SyncReport, 'visits' | 'updated' | 'updatedTo'>>,
): Note {
  return {
    parts: [
      // "Nothing left to send" only when no interview and no visit went.
      ...(r.submitted
        ? [{ key: 'device.syncedSent', vars: { count: r.submitted } }]
        : r.visits
          ? []
          : [{ key: 'device.syncedNothing' }]),
      ...(r.visits ? [{ key: 'device.visitsSent', vars: { count: r.visits } }] : []),
      ...(r.checkedIn ? [{ key: 'device.syncedCleared', vars: { count: r.checkedIn } }] : []),
      ...(r.updated
        ? [
            r.updatedTo
              ? { key: 'device.casesUpdated', vars: { count: r.updated, version: r.updatedTo } }
              : { key: 'device.casesUpdatedAny', vars: { count: r.updated } },
          ]
        : []),
    ],
  };
}

export function DevicePage() {
  const { projectId } = useParams({ from: '/app/projects/$projectId/device' });
  const search = useSearch({ from: '/app/projects/$projectId/device' });
  const { t, i18n } = useTranslation();
  // Why a case could not be sent: the device's own words, else the server's error's.
  const problemText = (code: string) =>
    t(`device.problems.${code}`, { defaultValue: t(`apiError.${code}`, { defaultValue: code }) });
  const navigate = useNavigate();
  const online = useOnline();
  const [state, setState] = useState<Awaited<ReturnType<typeof deviceState>> | null>(null);
  const [message, setMessage] = useNote(
    search.notice === 'queued' ? { key: 'device.notice.queued' } : null,
  );
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // The case whose visit without an interview is being recorded (the dialog stays on the page).
  const [visiting, setVisiting] = useState<DeviceCase | null>(null);
  const install = useRef<InstallPrompt | null>(null);
  const [canInstall, setCanInstall] = useState(false);
  const confirm = useConfirm();
  const storage = useStorageProtection();

  // The clock for deadlines and the stale-sync warning, moved on each minute.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const refresh = useCallback(async () => setState(await deviceState(projectId)), [projectId]);

  const project = useProject(projectId, { enabled: online });
  useEffect(() => {
    if (project.data) void rememberProject(projectId, project.data.name);
  }, [project.data, projectId]);

  const mine = useQuery({
    queryKey: ['device-candidates', projectId],
    queryFn: () => api<{ rows: CaseRow[] }>(`/projects/${projectId}/cases?assignedTo=me&limit=200`),
    enabled: online,
  });

  // The deadline and priority of the cases on this device, kept for when there is no connection.
  useEffect(() => {
    const data = mine.data;
    if (!data || !state?.cases.length) return;
    const details = state.cases.flatMap((c) => {
      const row = data.rows.find((r) => r.id === c.caseId);
      if (!row) return [];
      // The deadline the server keeps for the case (its project's rule, time zone, holidays).
      const dueAt = row.dueAt ? new Date(row.dueAt).toISOString() : null;
      return c.dueAt === dueAt && c.priority === row.priority
        ? []
        : [{ caseId: c.caseId, dueAt, priority: row.priority }];
    });
    if (details.length) void noteCaseDetails(details).then(refresh, () => undefined);
  }, [mine.data, state, refresh]);

  const sync = useCallback(
    async (manual = false) => {
      if (!navigator.onLine) return;
      setBusy(true);
      try {
        const r = await syncDevice(projectId);
        if (manual || r.submitted || r.checkedIn || r.visits || r.updated) setMessage(syncNote(r));
        await mine.refetch();
      } catch (e) {
        if (manual) setMessage(isOffline(e) ? { key: 'device.syncFailed' } : { error: e });
      } finally {
        setBusy(false);
        await refresh();
      }
    },
    [projectId, refresh, mine, setMessage],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Automatic sync: on arrival, every 30 s, and when the connection comes back.
  const latest = useRef(sync);
  latest.current = sync;
  useEffect(() => {
    void latest.current();
    const timer = setInterval(() => void latest.current(), SYNC_EVERY_MS);
    const back = () => void latest.current();
    window.addEventListener('online', back);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', back);
    };
  }, [projectId]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      install.current = e as InstallPrompt;
      setCanInstall(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  const onDevice = new Set(state?.cases.map((c) => c.caseId));
  const candidates = (mine.data?.rows ?? []).filter(
    (r) => (r.status === 'assigned' || r.status === 'in_progress') && !onDevice.has(r.id),
  );
  // A long list of cases to take comes in blocks of 20.
  const more = useShowMore(candidates.length);

  const download = async () => {
    setMessage(null);
    const go = await readyToDownload(confirm, t);
    void storage.refresh();
    if (!go) return;
    setBusy(true);
    try {
      const r = await downloadCases(projectId, [...picked]);
      setMessage({
        parts: [
          { key: 'device.downloaded', vars: { count: r.downloaded } },
          ...r.refused.map((x) => ({
            key: 'device.refused',
            vars: {
              id: mine.data?.rows.find((m) => m.id === x.caseId)?.externalId ?? x.caseId,
              reason: { key: `device.reasons.${x.code}`, vars: { defaultValue: x.code } },
            },
          })),
        ],
      });
      setPicked(new Set());
      await mine.refetch();
    } catch (e) {
      setMessage({ error: e });
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  // Asked from the notice's button, so Firefox can show its question to the person.
  const protect = async () => {
    await keepStorage();
    if (!(await storage.refresh()).persisted) setMessage({ key: 'device.storage.refused' });
  };

  const open = async (c: DeviceCase) => {
    try {
      const id = await startOnDevice(c.caseId);
      await navigate({
        to: '/projects/$projectId/interviews/$interviewId',
        params: { projectId, interviewId: id },
      });
    } catch (e) {
      setMessage({ error: e });
    }
  };

  const giveBack = async (c: DeviceCase) => {
    setBusy(true);
    try {
      await returnCases(projectId, [c.caseId]);
      await mine.refetch();
    } catch (e) {
      setMessage({ error: e });
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  // Saved on the device first, whatever the connection; sent at once when there is one.
  const saveVisit = async (c: DeviceCase, input: VisitInput) => {
    await recordVisit(c.caseId, input);
    setVisiting(null);
    setMessage({ key: 'device.visit.saved', vars: { id: c.externalId } });
    await refresh();
    if (navigator.onLine) void sync();
  };

  // The cases on this device: on a phone a card each (the case and its state, where, when it is
  // due and its priority, and the button to start it).
  const caseColumns: DataColumn<DeviceCase>[] = [
    {
      id: 'case',
      header: t('device.case'),
      sticky: 'start',
      className: 'whitespace-nowrap font-medium',
      cell: (c) => c.externalId,
    },
    {
      id: 'reach',
      header: t('interview.fieldwork'),
      // An address is read whole: it is what the interviewer goes by.
      clamp: false,
      cell: (c) => {
        const lines = toReach(c, t);
        return lines.length ? (
          <dl className="grid max-w-[22rem] grid-cols-[auto_1fr] gap-x-2" data-testid="reach">
            {lines.map((l, i) => (
              <div key={i} className="contents">
                <dt className="text-slate-600">{l.label}</dt>
                <dd className="min-w-0 break-words">{l.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          '—'
        );
      },
    },
    { id: 'priority', header: t('device.priority'), priority: 2, cell: (c) => c.priority ?? '—' },
    {
      id: 'due',
      header: t('device.due'),
      cell: (c) => (
        <span data-testid="due">
          {c.dueAt === undefined ? (
            '—'
          ) : c.dueAt === null ? (
            <span className="text-slate-600">{t('device.noDue')}</span>
          ) : Date.parse(c.dueAt) < now ? (
            <span className="font-medium text-red-ink-800">
              {t('device.overdue', { date: dateTime(c.dueAt) })}
            </span>
          ) : (
            dateTime(c.dueAt)
          )}
        </span>
      ),
    },
    {
      id: 'visits',
      header: t('device.visit.column'),
      priority: 2,
      cell: (c) => {
        const visits = c.visits ?? [];
        const last = visits.at(-1);
        if (!last) return '—';
        const waiting = unsentVisits(c).length;
        return (
          <span data-testid="visits" data-count={visits.length} data-unsent={waiting}>
            {t('device.visit.count', { count: visits.length })}
            {waiting ? ` · ${t('device.visit.unsent')}` : ''}
            <span className="block text-slate-700">
              {t('device.visit.last', {
                outcome: t(`device.visit.outcomes.${last.outcome}`, {
                  defaultValue: last.outcome,
                }),
                date: dateTime(last.at),
              })}
            </span>
            {last.appointmentAt ? (
              <span className="block font-medium">
                {t('device.visit.appointmentAt', { date: dateTime(last.appointmentAt) })}
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: 'state',
      header: t('device.state'),
      card: 'status',
      // The whole of it when cut at two lines: the problem syncing comes last.
      title: (c) =>
        [
          t(`device.status.${c.status}`),
          c.disposition && c.status !== 'started' ? dispositionLabel(t, c.disposition) : '',
          c.problem ? problemText(c.problem) : '',
        ]
          .filter(Boolean)
          .join(' · '),
      cell: (c) => (
        <>
          <Badge tone={statusTone[c.status]}>{t(`device.status.${c.status}`)}</Badge>
          {c.disposition && c.status !== 'started'
            ? ` · ${dispositionLabel(t, c.disposition)}`
            : ''}
          {c.problem ? (
            <span className="block text-red-ink-800">{problemText(c.problem)}</span>
          ) : null}
        </>
      ),
    },
  ];

  const name = project.data?.name ?? state?.projectName ?? '';
  const gps = state?.cases.find((c) => c.capi.gps === 'start_end')?.capi;
  const waiting = state?.waiting ?? 0;
  const held = state?.cases.length ?? 0;
  const stale =
    (waiting > 0 || held > 0) &&
    !!state?.lastSync &&
    now - Date.parse(state.lastSync) > STALE_SYNC_HOURS * 3_600_000;

  return (
    <div className="flex flex-col gap-4" data-testid="device">
      <PageHeader
        parents={[
          <Link
            key="projects"
            to="/projects"
            activeOptions={{ exact: true }}
            className="hover:underline"
          >
            {t('designer.projects')}
          </Link>,
          ...(name
            ? [
                <Link
                  key="project"
                  to="/projects/$projectId"
                  params={{ projectId }}
                  activeOptions={{ exact: true }}
                  className="hover:underline"
                >
                  {name}
                </Link>,
              ]
            : []),
        ]}
        title={<span aria-current="page">{t('device.title')}</span>}
        actions={
          canInstall ? (
            <button
              type="button"
              className={smallBtn}
              onClick={() => {
                void install.current?.prompt();
                setCanInstall(false);
              }}
            >
              {t('device.install')}
            </button>
          ) : null
        }
      />

      <section
        aria-labelledby="device-sync"
        data-testid="sync-card"
        className={`flex flex-wrap items-center gap-x-8 gap-y-2 rounded-xl border px-4 py-2.5 ${tone(online, waiting)}`}
      >
        <h2 id="device-sync" className="sr-only">
          {t('device.statusTitle')}
        </h2>
        <div className="flex items-center gap-3">
          <CloudIcon online={online} className="h-7 w-7" />
          <div className="flex flex-col">
            <span data-testid="connection" data-online={online} className="font-semibold">
              {online ? t('device.online') : t('device.offline')}
            </span>
            <span className="text-xs">
              {state?.lastSync
                ? t('device.lastSync', {
                    time: dateTimePlain(state.lastSync),
                  })
                : t('device.never')}
            </span>
          </div>
        </div>
        <p className="flex items-baseline gap-2" data-testid="waiting" data-count={waiting}>
          <span className="text-2xl font-bold tabular-nums">{waiting}</span>
          <span className="text-sm font-medium">{t('device.toSendLabel', { count: waiting })}</span>
        </p>
        {state?.visitsWaiting ? (
          <p className="text-sm font-medium" data-testid="visits-waiting">
            {t('device.visitsWaiting', { count: state.visitsWaiting })}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            type="button"
            size="sm"
            disabled={!online || busy}
            aria-describedby={online ? undefined : 'sync-unavailable'}
            onClick={() => void sync(true)}
          >
            {busy ? t('device.syncing') : t('device.syncNow')}
          </Button>
          {online ? null : (
            <span id="sync-unavailable" className="text-xs">
              {t('device.syncUnavailable')}
            </span>
          )}
        </div>
        {stale && state.lastSync ? (
          <p className="basis-full font-medium" data-testid="stale-sync">
            {t('device.stale', { age: ago(i18n.language, state.lastSync, now) })}
          </p>
        ) : null}
      </section>
      <p
        role="status"
        aria-live="polite"
        className="empty:hidden text-sm"
        data-testid="device-message"
      >
        {message}
      </p>
      {state?.closed.map((n) => (
        <section
          key={n.projectId}
          aria-labelledby={`closed-${n.projectId}`}
          data-testid="project-closed"
          data-project={n.projectId}
          data-kept={n.kept}
          className={`rounded-md border-l-4 px-3 py-2 text-sm ${n.kept ? 'border-amber-500 bg-amber-50 text-amber-ink-900' : 'border-slate-400 bg-slate-50 text-slate-800'}`}
        >
          <h2 id={`closed-${n.projectId}`} className="font-semibold">
            {t('device.closed.title')}
          </h2>
          <p>
            {(() => {
              const vars = {
                name: n.name ?? t('device.closed.unnamed'),
                date: dateTime(n.at),
              };
              if (n.kept) return t('device.closed.kept', { ...vars, count: n.kept });
              return n.removed
                ? t('device.closed.removed', { ...vars, count: n.removed })
                : t('device.closed.removedNone', vars);
            })()}
          </p>
        </section>
      ))}
      <StorageNotice protection={storage.protection} onProtect={() => void protect()} />
      {visiting ? (
        <VisitDialog
          c={visiting}
          onClose={() => setVisiting(null)}
          onSave={(input) => saveVisit(visiting, input)}
        />
      ) : null}
      {gps ? (
        <p className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-ink-900">
          <strong>{t('device.gpsTitle')}:</strong> {t('device.gpsOn')}. {gps.gpsNotice}
        </p>
      ) : null}

      <Card>
        <section aria-labelledby="device-cases" className="flex flex-col gap-2">
          <h2 id="device-cases" className="text-lg font-semibold">
            {t('device.onDevice')}
          </h2>
          {state?.cases.length ? (
            <>
              <DataTable
                data-testid="device-cases"
                // Inside the card: no frame of its own.
                className=""
                label={t('device.casesTable')}
                rows={state.cases}
                rowKey={(c) => c.caseId}
                rowLabel={(c) => c.externalId}
                rowProps={(c) => ({ 'data-case': c.externalId, 'data-status': c.status })}
                columns={caseColumns}
                primaryAction={(c) =>
                  c.status === 'ready' || c.status === 'started' ? (
                    <Button type="button" size="sm" onClick={() => void open(c)}>
                      {c.status === 'ready' ? t('device.start') : t('common.continue')}
                      <span className="sr-only"> {c.externalId}</span>
                    </Button>
                  ) : null
                }
                moreActions={(c) =>
                  c.status === 'ready'
                    ? [
                        // With or without a connection: it waits on the device until a sync.
                        {
                          type: 'item' as const,
                          id: 'visit',
                          label: t('device.visit.record', { id: c.externalId }),
                          onSelect: () => setVisiting(c),
                        },
                        ...(online && !unsentVisits(c).length
                          ? [
                              {
                                type: 'item' as const,
                                id: 'return',
                                label: t('device.returnCase', { id: c.externalId }),
                                disabled: busy,
                                onSelect: () => void giveBack(c),
                              },
                            ]
                          : []),
                      ]
                    : []
                }
                moreLabel={(c) => t('device.caseActions', { id: c.externalId })}
              />
              <p className="flex items-center text-xs text-slate-700" data-testid="device-privacy">
                {t('device.privacyShort')}
                <InfoTip
                  id="device-privacy"
                  term={t('device.privacyShort')}
                  text={t('device.privacy')}
                  align="start"
                />
              </p>
            </>
          ) : (
            <p className="text-slate-600">{t('device.empty')}</p>
          )}
        </section>
      </Card>
      <Card>
        <section aria-labelledby="device-download" className="flex flex-col gap-2">
          <h2 id="device-download" className="text-lg font-semibold">
            {t('device.download')}
          </h2>
          {!online ? (
            <p className="text-slate-700">{t('device.needsConnection')}</p>
          ) : candidates.length ? (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void download();
              }}
            >
              <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3" data-testid="download-list">
                {candidates.slice(0, more.shown).map((r) => (
                  <li key={r.id}>
                    <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm">
                      <input
                        type="checkbox"
                        aria-label={t('device.select', { id: r.externalId })}
                        checked={picked.has(r.id)}
                        onChange={(e) => {
                          const next = new Set(picked);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          setPicked(next);
                        }}
                      />
                      <span className="font-medium">{r.externalId}</span>
                      <span className="text-slate-600">{place(r)}</span>
                      {r.checkedOutAt ? (
                        <span className="text-xs text-amber-ink-800">
                          ({t('device.elsewhere')})
                        </span>
                      ) : null}
                    </label>
                  </li>
                ))}
              </ul>
              <ShowMoreButton more={more} />
              <div>
                <Button type="submit" disabled={busy || !picked.size}>
                  {t('device.downloadSelected')}
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-slate-600">{t('device.noneToDownload')}</p>
          )}
          <FoldedHelp>{t('device.downloadHelp')}</FoldedHelp>
        </section>
      </Card>
      <DeviceGuide />
    </div>
  );
}
