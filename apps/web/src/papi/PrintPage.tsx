import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { respondentFromCase, type CompiledQuestionnaire } from '@wansurvey/logic';
import { PaperForm, pick } from '@wansurvey/renderer';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Button, PageHeader, TableScroll } from '../routes/ui.js';
import { QrCode } from './QrCode.js';
import { chosenFormatLocale } from '../format.js';

interface Forms {
  questionnaire: { id: string; name: string };
  version: number;
  compiled: CompiledQuestionnaire;
  cases: { id: string; externalId: string; sample: Record<string, unknown> }[];
}

/**
 * Printable paper forms (P1): per case a cover with the case id, its QR code and the case
 * data, then the questionnaire with codes beside the options and routing as instructions.
 * The browser prints it or saves it as PDF.
 */
export function PrintPage() {
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const search = useSearch({ strict: false }) as {
    filter?: string;
    limit?: number;
    caseIds?: string;
    q?: string;
  };
  const { t } = useTranslation();
  const forms = useQuery({
    queryKey: ['papi-forms', projectId, search],
    queryFn: () => {
      const q = new URLSearchParams();
      if (search.filter) q.set('filter', search.filter);
      if (search.limit) q.set('limit', String(search.limit));
      if (search.caseIds) q.set('caseIds', search.caseIds);
      if (search.q) q.set('questionnaireId', search.q);
      return api<Forms>(`/projects/${projectId}/papi/forms?${q.toString()}`);
    },
  });
  const f = forms.data;
  const lang = f?.compiled.questionnaire.defaultLanguage ?? 'es';
  return (
    <div className="flex flex-col gap-4" data-testid="print">
      {/* As the feedback slips: "← Back", the title and what is printed (one line, cut short)
          on the account's row; the button in a bar under it. None of it is printed. */}
      <PageHeader
        noPrint
        icon={
          <Link
            to="/projects/$projectId"
            params={{ projectId }}
            search={{ tab: 'paper', ...(search.q ? { q: search.q } : {}) }}
            className="touch-link flex-none whitespace-nowrap text-sm text-slate-600 hover:underline"
            title={t('papi.print.back')}
          >
            ← {t('feedback.back')}
          </Link>
        }
        title={t('papi.print.title')}
        aside={
          f ? (
            <span
              className="min-w-0 flex-1 basis-0 truncate text-sm font-normal text-slate-700"
              title={`${f.questionnaire.name} · v${f.version} · ${t('papi.print.count', { count: f.cases.length })}`}
            >
              {f.questionnaire.name} · v{f.version} ·{' '}
              {t('papi.print.count', { count: f.cases.length })}
            </span>
          ) : null
        }
      />
      <div
        className="no-print flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm shadow-card"
        data-testid="print-controls"
      >
        <span className="min-w-0 flex-1 text-slate-600">{t('papi.print.hint')}</span>
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          onClick={() => window.print()}
          disabled={!f?.cases.length}
        >
          {t('papi.print.print')}
        </Button>
      </div>
      {f && !f.cases.length ? <p>{t('papi.print.none')}</p> : null}
      {f?.cases.map((c) => (
        <article
          key={c.id}
          className="paper-form min-w-0 break-after-page rounded-xl border border-slate-200 bg-white p-6 shadow-sm max-sm:p-4 print:border-0 print:p-0 print:shadow-none"
          data-case={c.externalId}
          lang={lang}
        >
          <header className="mb-6 flex items-start justify-between gap-6 border-b-2 border-slate-800 pb-4">
            <div className="flex flex-col gap-2">
              <p className="text-lg font-semibold">{pick(f.compiled.questionnaire.title, lang)}</p>
              <p className="text-3xl font-bold tracking-wide">
                <span className="mr-2 text-base font-normal text-slate-600">
                  {t('papi.print.case')}
                </span>
                {c.externalId}
              </p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
                {Object.entries(c.sample).map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="font-mono text-slate-600">{k}</dt>
                    <dd>{v === null || v === undefined ? '—' : String(v)}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
                {(['interviewer', 'date', 'duration'] as const).map((k) => (
                  <p key={k}>
                    {t(`papi.print.${k}`)}:{' '}
                    <span className="inline-block w-32 border-b border-slate-800">&nbsp;</span>
                  </p>
                ))}
              </div>
            </div>
            <QrCode value={c.externalId} label={t('papi.print.qr', { id: c.externalId })} />
          </header>
          {/* On a narrow screen a wide part of the form (a roster's table) scrolls inside the
              form instead of widening the page (R1); printed, it is laid out whole. */}
          <TableScroll label={t('papi.print.formOf', { id: c.externalId })} className="min-w-0">
            <PaperForm
              compiled={f.compiled}
              lang={lang}
              formatLocale={chosenFormatLocale()}
              formId={c.externalId}
              context={{ case: c.sample, respondent: respondentFromCase(c.sample) }}
            />
          </TableScroll>
          {/* The end of each form has the case's code too: a stack is split and matched. */}
          <footer className="mt-4 flex items-center justify-end gap-3 text-sm">
            <span className="font-mono">{c.externalId}</span>
            <QrCode
              value={`${c.externalId}#end`}
              label={t('papi.print.qrEnd', { id: c.externalId })}
              size={64}
            />
          </footer>
        </article>
      ))}
    </div>
  );
}
