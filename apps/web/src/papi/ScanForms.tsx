import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, upload } from '../api.js';
import { smallBtn } from '../designer/fields.js';
import { dateTime } from '../format.js';
import { localiseError } from '../i18n-messages.js';
import { deviceId, keepOnDevice, type InterviewPayload } from '../interview/useInterview.js';
import { ShowMoreButton, useShowMore } from '../routes/ShowMore.js';
import { Button, DataTable, Drawer, FileInput, type DataColumn } from '../routes/ui.js';
import { InfoTip } from '../cases/samplingControls.js';

interface ScanForm {
  id: string;
  externalId: string;
  interviewId: string | null;
  status: 'review' | 'done' | 'duplicate';
  pagesExpected: number;
  pagesFound: number[];
  issues: { name: string; kind: string }[];
}
interface Batch {
  id: string;
  fileName: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  pages: number;
  error: string | null;
  createdAt: string;
  uploadedBy: string | null;
  forms: ScanForm[];
  unreadPages: { pageNo: number; problem: string }[];
}

const STATUS_CLS: Record<ScanForm['status'], string> = {
  review: 'bg-amber-100 text-amber-ink-900',
  done: 'bg-emerald-100 text-emerald-ink-900',
  duplicate: 'bg-slate-200 text-slate-800',
};

/**
 * Scanned paper forms: upload PDFs (each may hold many forms), see what was read, and finish
 * each form's second round in the keying screen.
 */
export function ScanForms({
  projectId,
  canComplete,
}: {
  projectId: string;
  /** Clerks finish forms in the keying screen; others only follow them. */
  canComplete: boolean;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [files, setFiles] = useState<File[]>([]);
  // What to say, not the text: it follows the interface language when it changes.
  const [message, setMessage] = useState<{ uploaded: number } | { error: unknown } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [uploading, setUploading] = useState(false);
  const formId = useId();
  const list = useQuery({
    queryKey: ['papi-scans', projectId],
    queryFn: () => api<Batch[]>(`/projects/${projectId}/papi/scans`),
    // Look again while something is still being read.
    refetchInterval: (q) =>
      q.state.data?.some((b) => b.status === 'queued' || b.status === 'running') ? 2000 : false,
  });
  // Many uploads come in blocks of 10 batches, the newest first.
  const batches = useShowMore(list.data?.length ?? 0, 10);
  const send = useMutation({
    mutationFn: () => {
      const form = new FormData();
      for (const f of files) form.append('files', f);
      return upload<{ batches: string[] }>(`/projects/${projectId}/papi/scans`, form);
    },
    onSuccess: async (r) => {
      setMessage({ uploaded: r.batches.length });
      setUploading(false);
      setFiles([]);
      setInputKey((k) => k + 1);
      await qc.invalidateQueries({ queryKey: ['papi-scans', projectId] });
    },
    onError: (e) => setMessage({ error: e }),
  });
  // The second round: this device takes the form's interview, which opens like any keyed form.
  const complete = async (f: ScanForm) => {
    try {
      const { interviewId } = await api<{ interviewId: string }>(
        `/projects/${projectId}/papi/scans/forms/${f.id}/claim`,
        { method: 'POST' },
      );
      const p = await api<InterviewPayload>(`/interviews/${interviewId}/takeover`, {
        method: 'POST',
        body: { deviceId: await deviceId() },
      });
      await keepOnDevice(p);
      await navigate({
        to: '/projects/$projectId/interviews/$interviewId',
        params: { projectId, interviewId },
      });
    } catch (e) {
      setMessage({ error: e });
    }
  };

  const status = (
    <p role="status" aria-live="polite" className="empty:hidden">
      {!message
        ? null
        : 'uploaded' in message
          ? t('papi.scans.uploaded', { count: message.uploaded })
          : localiseError(t, message.error)}
    </p>
  );
  // A fresh panel each time: no file left from a panel closed without uploading.
  const openUpload = (v: boolean) => {
    setFiles([]);
    setInputKey((k) => k + 1);
    if (v) setMessage(null);
    setUploading(v);
  };

  return (
    <section aria-labelledby="papi-scans" className="flex flex-col gap-3" data-testid="scans">
      {/* The title and the button that opens the upload: the batches come right under it. */}
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="papi-scans" className="text-base font-semibold">
          {t('papi.scans.title')}
        </h2>
        <Button type="button" size="sm" onClick={() => openUpload(true)}>
          {t('papi.scans.open')}
        </Button>
      </div>
      {uploading ? (
        <Drawer
          title={t('papi.scans.open')}
          onClose={() => openUpload(false)}
          footer={
            <Button type="submit" form={formId} disabled={!files.length || send.isPending}>
              {t('papi.scans.upload')}
            </Button>
          }
        >
          <form
            id={formId}
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (files.length) send.mutate();
            }}
          >
            <p className="flex items-center text-slate-600">
              {t('papi.scans.helpShort')}
              <InfoTip id="scans-help" term={t('papi.scans.open')} text={t('papi.scans.help')} />
            </p>
            <FileInput
              key={inputKey}
              label={t('papi.scans.choose')}
              accept="application/pdf,.pdf"
              multiple
              onChange={(e) => setFiles([...(e.target.files ?? [])])}
            />
            {status}
          </form>
        </Drawer>
      ) : null}
      {/* While the panel is open, what happened is said in it (the page behind is inert). */}
      {uploading ? null : status}
      {list.data && !list.data.length ? (
        <p className="text-slate-600">{t('papi.scans.none')}</p>
      ) : null}
      {(list.data ?? []).slice(0, batches.shown).map((b) => (
        <article
          key={b.id}
          className="min-w-0 rounded-lg border border-slate-200 bg-white p-3"
          data-batch={b.fileName}
        >
          <header className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 font-semibold [overflow-wrap:anywhere]">
              {t('papi.scans.batch', {
                file: b.fileName,
                pages: b.pages,
                when: dateTime(b.createdAt),
              })}
            </h3>
            <span
              className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium"
              data-testid="batch-status"
            >
              {t(`papi.scans.status.${b.status}`)}
            </span>
            {b.error ? <span className="text-xs text-red-ink-800">{b.error}</span> : null}
          </header>
          {b.forms.length ? (
            <BatchForms
              forms={b.forms}
              label={b.fileName}
              canComplete={canComplete}
              onComplete={(f) => void complete(f)}
            />
          ) : null}
          {b.unreadPages.length ? (
            <div className="mt-2 text-xs">
              <h4 className="font-semibold">{t('papi.scans.unread')}</h4>
              <ul className="list-disc pl-5 text-slate-700">
                {b.unreadPages.map((p) => (
                  <li key={p.pageNo}>
                    {t('papi.scans.page', { n: p.pageNo })}: {t(`papi.scans.problems.${p.problem}`)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </article>
      ))}
      <ShowMoreButton more={batches} />
    </section>
  );
}

/**
 * The forms of a batch, 20 at a time (a PDF may hold a whole stack of them): a table, and one
 * card per form on a phone with "Complete" at its foot (R2).
 */
function BatchForms({
  forms,
  label,
  canComplete,
  onComplete,
}: {
  forms: ScanForm[];
  label: string;
  canComplete: boolean;
  onComplete(f: ScanForm): void;
}) {
  const { t } = useTranslation();
  const more = useShowMore(forms.length);
  const columns: DataColumn<ScanForm>[] = [
    {
      id: 'form',
      header: t('papi.scans.form'),
      sticky: 'start',
      cell: (f) => <span className="font-mono">{f.externalId}</span>,
      title: (f) => f.externalId,
    },
    {
      id: 'state',
      header: t('papi.scans.state'),
      card: 'status',
      cell: (f) => (
        <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_CLS[f.status]}`}>
          {t(`papi.scans.formStatus.${f.status}`)}
        </span>
      ),
      title: (f) => t(`papi.scans.formStatus.${f.status}`),
    },
    {
      id: 'pages',
      header: t('papi.scans.pages'),
      className: 'tabular-nums',
      title: (f) => `${f.pagesFound.length}/${f.pagesExpected}`,
      cell: (f) => (
        <>
          {f.pagesFound.length}/{f.pagesExpected}
          {f.pagesFound.length < f.pagesExpected ? (
            <span className="ml-1 text-xs text-red-ink-800">{t('papi.scans.missingPages')}</span>
          ) : null}
        </>
      ),
    },
    {
      id: 'to-check',
      header: t('papi.scans.toCheck'),
      maxWidth: '20rem',
      className: 'text-xs text-slate-700',
      cell: (f) => {
        if (f.status !== 'review') return '—';
        const counts = new Map<string, number>();
        for (const i of f.issues) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
        return [...counts].map(([k, n]) => `${n} ${t(`papi.scans.kinds.${k}`)}`).join(' · ');
      },
    },
  ];
  return (
    <div className="flex flex-col gap-2">
      <DataTable
        // Inside the batch's box: no frame of its own.
        className=""
        label={`${t('papi.scans.form')} · ${label}`}
        rows={forms.slice(0, more.shown)}
        rowKey={(f) => f.id}
        rowLabel={(f) => f.externalId}
        rowProps={(f) => ({ 'data-form': f.externalId })}
        columns={columns}
        primaryAction={(f) =>
          canComplete && f.status === 'review' && f.interviewId ? (
            <button
              type="button"
              className={smallBtn}
              aria-label={t('papi.scans.completeCase', { id: f.externalId })}
              onClick={() => onComplete(f)}
            >
              {t('papi.scans.complete')}
            </button>
          ) : null
        }
      />
      <ShowMoreButton more={more} />
    </div>
  );
}
