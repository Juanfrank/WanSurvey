import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Dialog } from '../ui/Dialog.js';
import { useNote } from '../i18n-messages.js';
import { ago } from '../interview/side.js';
import { Badge, Button, Card, DataTable, type DataColumn } from '../routes/ui.js';

/** After this long without a sync, a device holding cases is flagged (as on the device page). */
const STALE_SYNC_HOURS = 24;

/** One device of a person in the project (`capi/devices/list`, for those who assign cases). */
interface OneDevice {
  userId: string;
  deviceId: string;
  cases: number;
  lastSync: string | null;
  revokedAt: string | null;
}

interface DeviceRow {
  userId: string;
  name: string;
  cases: number;
  devices: number;
  checkedOutAt: string | null;
  lastSync: string | null;
}

/**
 * For supervisors, on the live dashboard (169): how many cases each interviewer holds on a
 * device and when their devices last synchronised; long silences with cases on board first.
 */
export function DevicesCard({ projectId, at }: { projectId: string; at: string }) {
  const { t, i18n } = useTranslation();
  // Re-read at most once a minute, following the snapshots.
  const rows = useQuery({
    queryKey: ['capi-devices', projectId, at.slice(0, 16)],
    queryFn: () => api<DeviceRow[]>(`/projects/${projectId}/capi/devices`),
    placeholderData: (prev) => prev,
  });
  // Each device, for marking one lost (M10): only those who assign the project's cases get it.
  const list = useQuery({
    queryKey: ['capi-device-list', projectId, at.slice(0, 16)],
    queryFn: () => api<OneDevice[]>(`/projects/${projectId}/capi/devices/list`),
    retry: false,
    placeholderData: (prev) => prev,
  });
  const [open, setOpen] = useState<DeviceRow | null>(null);
  if (!rows.data) return null;
  const now = Date.parse(at);
  const lastOf = (r: DeviceRow) => r.lastSync ?? r.checkedOutAt;
  const stale = (r: DeviceRow) => {
    const last = lastOf(r);
    return r.cases > 0 && (!last || now - Date.parse(last) > STALE_SYNC_HOURS * 3_600_000);
  };
  const columns: DataColumn<DeviceRow>[] = [
    { id: 'who', header: t('device.team.who'), sticky: 'start', cell: (r) => r.name },
    {
      id: 'cases',
      header: t('device.team.cases'),
      align: 'end',
      title: (r) => String(r.cases),
      cell: (r) => (
        <>
          {r.cases}
          {r.devices > 1 ? (
            <span className="block text-xs text-slate-600">
              {t('device.team.devices', { count: r.devices })}
            </span>
          ) : null}
        </>
      ),
    },
    {
      id: 'last-sync',
      header: t('device.team.lastSync'),
      cell: (r) => {
        const last = lastOf(r);
        return (
          <>
            <span className="mr-2">{last ? ago(i18n.language, last, now) : t('device.never')}</span>
            {stale(r) ? <Badge tone="warning">{t('device.team.stale')}</Badge> : null}
          </>
        );
      },
    },
    ...(list.data
      ? [
          {
            id: 'devices',
            header: t('device.team.device'),
            cell: (r: DeviceRow) =>
              list.data.some((d) => d.userId === r.userId) ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setOpen(r)}
                  aria-label={t('device.team.devicesOf', { name: r.name })}
                >
                  {t('device.team.device')}
                </Button>
              ) : null,
          } satisfies DataColumn<DeviceRow>,
        ]
      : []),
  ];
  return (
    <Card className="flex flex-col gap-2">
      {open && list.data ? (
        <PersonDevices
          projectId={projectId}
          name={open.name}
          devices={list.data.filter((d) => d.userId === open.userId)}
          now={now}
          onChanged={() => void Promise.all([list.refetch(), rows.refetch()])}
          onClose={() => setOpen(null)}
        />
      ) : null}
      <h3 className="font-medium">{t('device.team.title')}</h3>
      <DataTable
        data-testid="team-devices"
        // Inside the card: no frame of its own.
        className=""
        label={t('device.team.title')}
        rows={rows.data}
        rowKey={(r) => r.userId}
        rowLabel={(r) => r.name}
        rowProps={(r) => ({ 'data-user': r.name })}
        columns={columns}
        empty={<p className="text-slate-600">{t('device.team.none')}</p>}
      />
    </Card>
  );
}

/**
 * A person's devices in the project, each of which can be marked lost (M10): it then deletes
 * what it keeps the next time it connects, and its cases are freed. Asked once more first.
 */
function PersonDevices({
  projectId,
  name,
  devices,
  now,
  onChanged,
  onClose,
}: {
  projectId: string;
  name: string;
  devices: OneDevice[];
  now: number;
  onChanged(): void;
  onClose(): void;
}) {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState<OneDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useNote();
  const revoke = async (d: OneDevice) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await api<{ released: number }>(`/projects/${projectId}/capi/devices/revoke`, {
        method: 'POST',
        body: { deviceId: d.deviceId },
      });
      setNote({ key: 'device.team.revokedDone', vars: { count: r.released } });
      setAsking(null);
      onChanged();
    } catch (e) {
      setNote({ error: e });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={asking ? t('device.team.revokeTitle') : t('device.team.devicesOf', { name })}
      onClose={onClose}
      footer={
        asking ? (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setAsking(null)}
            >
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void revoke(asking)}>
              {t('device.team.revokeConfirm')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="person-devices">
        {asking ? (
          <ul className="list-disc space-y-1 pl-5" data-testid="revoke-consequences">
            <li>{t('device.team.revokeWipe')}</li>
            <li>{t('device.team.revokeBlocked')}</li>
            <li>{t('device.team.revokeLost')}</li>
            <li>{t('device.team.revokeFreed', { count: asking.cases })}</li>
          </ul>
        ) : (
          <ul className="flex flex-col gap-2">
            {devices.map((d) => (
              <li
                key={d.deviceId}
                className="flex flex-wrap items-center justify-between gap-2"
                data-device={d.deviceId}
              >
                <span>
                  <span className="font-mono text-xs">{d.deviceId.slice(-8)}</span>
                  {' · '}
                  {t('device.team.deviceCases', { count: d.cases })}
                  {' · '}
                  {d.lastSync ? ago(i18n.language, d.lastSync, now) : t('device.never')}
                </span>
                {d.revokedAt ? (
                  <Badge tone="warning">{t('device.team.revoked')}</Badge>
                ) : (
                  <Button type="button" variant="secondary" onClick={() => setAsking(d)}>
                    {t('device.team.revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p role="status" className="empty:hidden">
          {note}
        </p>
      </div>
    </Dialog>
  );
}
