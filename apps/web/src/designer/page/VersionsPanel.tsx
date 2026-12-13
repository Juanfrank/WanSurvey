import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { DataTable } from '../../routes/DataTable.js';
import { Card } from '../../routes/ui.js';
import {
  currentVersion,
  download,
  useFieldwork,
  useRetire,
  useVersions,
  type VersionSummary,
} from '../hooks.js';
import { ComparePanel } from '../ComparePanel.js';
import { type DraftApi } from '../useDraft.js';
import { dateTime } from '../../format.js';
import { useConfirm } from '../../ui/confirm.js';

export function VersionsPanel({
  projectId,
  qid,
  canPublish,
  draft,
}: {
  projectId: string;
  qid: string;
  canPublish: boolean;
  draft: DraftApi['questionnaire'];
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const versions = useVersions(projectId, qid);
  const fieldwork = useFieldwork(projectId, qid);
  const retire = useRetire(projectId, qid);
  const current = currentVersion(versions.data);
  // Which version new interviews get, and what each older one is still used for: every version
  // published and not retired used to read «In use», the current one and the older alike (and
  // beside «Fieldwork closed» too).
  const statusOf = (v: VersionSummary) => {
    const open = v.openInterviews ?? 0;
    if (v.status !== 'published')
      return open
        ? `${t('designer.versions.retired')} · ${t('designer.versions.stillOpen', { count: open })}`
        : t('designer.versions.retired');
    if (v.version === current)
      return fieldwork.questionnaireState && fieldwork.questionnaireState !== 'active'
        ? t('designer.versions.latest')
        : t('designer.versions.current');
    return open
      ? t('designer.versions.olderOpen', { count: open })
      : t('designer.versions.olderDone');
  };
  const [viewing, setViewing] = useState<number | null>(null);
  const full = useQuery({
    queryKey: ['version', qid, viewing],
    queryFn: () =>
      api<{ definition: unknown }>(
        `/projects/${projectId}/questionnaires/${qid}/versions/${viewing}`,
      ),
    enabled: viewing !== null,
  });
  useEffect(() => {
    if (viewing !== null && full.data) {
      download(`questionnaire-v${viewing}.json`, full.data.definition);
      setViewing(null);
    }
  }, [full.data, viewing]);

  if (!versions.data?.length) return <Card>{t('designer.versions.none')}</Card>;
  return (
    <Card>
      {/* A table from 600 px; on a phone one card per version (its status beside it, the
      date and the data mapping under it, download and retire behind its «⋯»). */}
      <h2 className="mb-2 font-semibold">{t('designer.versions.title')}</h2>
      <DataTable
        label={t('designer.versions.title')}
        className=""
        data-testid="versions"
        rows={versions.data}
        rowKey={(v) => String(v.version)}
        rowLabel={(v) => `v${v.version}`}
        rowProps={(v) => ({ 'data-version': v.version })}
        columns={[
          {
            id: 'version',
            header: t('designer.versions.version'),
            sticky: 'start',
            className: 'font-mono',
            cell: (v) => `v${v.version}`,
          },
          {
            id: 'status',
            header: t('designer.versions.status'),
            card: 'status',
            maxWidth: '20rem',
            title: (v) => statusOf(v),
            cell: (v) => <span data-testid="version-status">{statusOf(v)}</span>,
          },
          {
            id: 'published',
            header: t('designer.versions.publishedAt'),
            maxWidth: '22rem',
            cell: (v) => `${dateTime(v.publishedAt)}${v.publishedBy ? ` · ${v.publishedBy}` : ''}`,
          },
          {
            id: 'mapping',
            header: t('designer.versions.mapping'),
            cell: (v) => (v.hasMapping ? t('designer.versions.yes') : '—'),
          },
        ]}
        // The card's body: each label and its value on one line, so the date is never cut
        // beside the long "data mapping" label.
        card={(v) => (
          <dl className="grid gap-y-0.5">
            <div>
              <dt className="inline text-slate-600">{t('designer.versions.publishedAt')}: </dt>
              <dd className="inline">
                {dateTime(v.publishedAt)}
                {v.publishedBy ? ` · ${v.publishedBy}` : ''}
              </dd>
            </div>
            <div>
              <dt className="inline text-slate-600">{t('designer.versions.mapping')}: </dt>
              <dd className="inline">{v.hasMapping ? t('designer.versions.yes') : '—'}</dd>
            </div>
          </dl>
        )}
        moreLabel={(v) => t('designer.versions.actions', { version: v.version })}
        moreActions={(v) => [
          {
            type: 'item',
            id: 'download',
            label: t('designer.versions.download'),
            onSelect: () => setViewing(v.version),
          },
          ...(canPublish && v.status === 'published'
            ? [
                {
                  type: 'item' as const,
                  id: 'retire',
                  label: t('designer.versions.retire'),
                  onSelect: async () => {
                    if (
                      await confirm({
                        message: t('designer.versions.confirmRetire', { version: v.version }),
                        danger: true,
                      })
                    )
                      retire.mutate(v.version);
                  },
                },
              ]
            : []),
        ]}
      />
      <div className="mt-6 border-t border-slate-200 pt-4">
        <ComparePanel projectId={projectId} qid={qid} versions={versions.data} draft={draft} />
      </div>
    </Card>
  );
}
