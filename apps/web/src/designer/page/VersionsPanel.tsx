import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { useNote } from '../../i18n-messages.js';
import { useSaveMutation } from '../../queries.js';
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
  name,
  canPublish,
  canEdit,
  draft,
  onRestore,
}: {
  projectId: string;
  qid: string;
  /** The questionnaire's name, for the name of a copy. */
  name: string;
  canPublish: boolean;
  canEdit: boolean;
  draft: DraftApi['questionnaire'];
  /** Puts a version's content in the draft, as one change that Undo takes back. */
  onRestore(definition: unknown, version: number): void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const navigate = useNavigate();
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
  // What retiring changes: which version new interviews get after it, the interviews that still
  // end on it, and the cases waiting on devices with it (they move on their next sync).
  const retireMessage = (v: VersionSummary) => {
    const published = (versions.data ?? []).filter((x) => x.status === 'published');
    const next =
      v.version === current
        ? published
            .filter((x) => x.version !== v.version)
            .reduce<number | null>((a, x) => (a === null || x.version > a ? x.version : a), null)
        : current;
    const open = v.openInterviews ?? 0;
    const onDevices = v.onDevices ?? 0;
    return [
      t('designer.versions.confirmRetire', { version: v.version }),
      next === null
        ? t('designer.versions.retireNoneLeft')
        : v.version === current
          ? t('designer.versions.retireFallsBack', { version: next })
          : t('designer.versions.retireNewOnCurrent', { version: next }),
      ...(open ? [t('designer.versions.retireOpen', { count: open })] : []),
      ...(onDevices
        ? [
            next === null
              ? t('designer.versions.retireDevicesStay', { count: onDevices })
              : t('designer.versions.retireDevicesMove', { count: onDevices, version: next }),
          ]
        : []),
    ].join('\n\n');
  };
  const [note, setNote] = useNote();
  const definitionOf = (version: number) =>
    api<{ definition: unknown }>(
      `/projects/${projectId}/questionnaires/${qid}/versions/${version}`,
    ).then((r) => r.definition);
  // Back to what was published: an edit that went wrong (an option removed, its translation lost)
  // used to have to be redone by hand once the page had been reloaded and Undo was gone.
  const restore = useSaveMutation({
    mutationFn: (version: number) => definitionOf(version),
    onSuccess: async (definition, version) => onRestore(definition, version),
    setNote,
  });
  const duplicate = useSaveMutation({
    mutationFn: ({ version, copy, modes }: { version: number; copy: string; modes: string[] }) =>
      api<{ id: string }>(`/projects/${projectId}/questionnaires`, {
        method: 'POST',
        body: { name: copy, modes, source: { kind: 'version', questionnaireId: qid, version } },
      }),
    onSuccess: async (r) => {
      await navigate({
        to: '/projects/$projectId/questionnaires/$qid',
        params: { projectId, qid: r.id },
      });
    },
    invalidate: [['questionnaires', projectId]],
    setNote,
  });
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
      {note ? (
        <p role="alert" className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-ink-800">
          {note}
        </p>
      ) : null}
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
          ...(canEdit
            ? [
                {
                  type: 'item' as const,
                  id: 'restore',
                  label: t('designer.versions.restore'),
                  onSelect: async () => {
                    if (
                      await confirm({
                        title: t('designer.versions.restoreTitle', { version: v.version }),
                        message: t('designer.versions.confirmRestore', { version: v.version }),
                        confirmLabel: t('designer.versions.restoreConfirm'),
                        danger: true,
                      })
                    )
                      restore.mutate(v.version);
                  },
                },
                {
                  type: 'item' as const,
                  id: 'duplicate',
                  label: t('designer.versions.duplicate'),
                  onSelect: async () => {
                    const copy = t('designer.versions.duplicateName', { name, version: v.version });
                    if (
                      await confirm({
                        title: t('designer.versions.duplicateTitle', { version: v.version }),
                        message: t('designer.versions.confirmDuplicate', {
                          copy,
                          version: v.version,
                        }),
                        confirmLabel: t('designer.qActions.duplicateConfirm'),
                      })
                    ) {
                      // The copy is fielded in the modes the version was made for.
                      const def = (await definitionOf(v.version).catch(() => null)) as {
                        modes?: string[];
                      } | null;
                      duplicate.mutate({
                        version: v.version,
                        copy,
                        modes: def?.modes?.length ? def.modes : (draft?.modes ?? []),
                      });
                    }
                  },
                },
              ]
            : []),
          ...(canPublish && v.status === 'published'
            ? [
                {
                  type: 'item' as const,
                  id: 'retire',
                  label: t('designer.versions.retire'),
                  onSelect: async () => {
                    if (
                      await confirm({
                        message: retireMessage(v),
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
