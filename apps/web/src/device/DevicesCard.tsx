import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { ago } from '../interview/side.js';
import { Badge, Card, DataTable, type DataColumn } from '../routes/ui.js';

/** After this long without a sync, a device holding cases is flagged (as on the device page). */
const STALE_SYNC_HOURS = 24;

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
  ];
  return (
    <Card className="flex flex-col gap-2">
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
