import {
  applyTexts,
  textsFromCsv,
  textsFromXliff,
  textsToCsv,
  textsToXliff,
  type ApplyResult,
} from '@wansurvey/logic';
import type { Questionnaire } from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, smallBtn } from '../ui/fields.js';
import { InfoTip } from '../cases/samplingControls.js';
import type { Draft } from './tree.js';
import { DataTable } from '../routes/DataTable.js';
import { FileInput } from '../routes/ui.js';
import { useNote } from '../i18n-messages.js';

const PREVIEW_ROWS = 50;

function readText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsText(file);
  });
}

function saveText(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Sends texts to translators and back: a CSV with one column per language, or an XLIFF 2.0
 * file per target language. An import is previewed and applied as one change (Ctrl+Z undoes it).
 */
export function TranslationsPanel({ draft, change }: { draft: Draft; change(next: Draft): void }) {
  const { t } = useTranslation();
  const [result, setResult] = useState<(ApplyResult & { file: string }) | null>(null);
  const [error, setError] = useNote();
  const [done, setDone] = useNote();
  const source = draft.defaultLanguage;
  const targets = draft.languages.filter((l) => l !== source);
  // The text functions take a parsed questionnaire but read the parts a draft may lack (answer
  // sets, scripts, special codes) with fallbacks, so the draft is passed as is.
  const texts = draft as Questionnaire;

  const read = async (file: File) => {
    setError(null);
    setDone(null);
    setResult(null);
    try {
      const text = await readText(file);
      const rows = /\.(xlf|xliff)$/i.test(file.name)
        ? textsFromXliff(text).rows
        : textsFromCsv(text);
      setResult({ ...applyTexts(texts, rows), file: file.name });
    } catch (e) {
      setError({
        key: 'designer.translations.unreadable',
        vars: { message: (e as Error).message },
      });
    }
  };

  return (
    <Group
      title={t('designer.translations.title')}
      tip={
        <InfoTip
          id="translations-intro"
          term={t('designer.translations.title')}
          text={t('designer.translations.intro')}
          align="start"
        />
      }
    >
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={smallBtn}
          onClick={() => saveText(`${draft.id}-texts.csv`, textsToCsv(texts), 'text/csv')}
        >
          {t('designer.translations.exportCsv')}
        </button>
        {targets.map((l) => (
          <button
            key={l}
            type="button"
            className={smallBtn}
            onClick={() =>
              saveText(
                `${draft.id}-${source}-${l}.xlf`,
                textsToXliff(texts, source, l),
                'application/xliff+xml',
              )
            }
          >
            {t('designer.translations.exportXliff', { from: source, to: l })}
          </button>
        ))}
      </div>
      <FileInput
        label={t('designer.translations.import')}
        accept=".csv,.xlf,.xliff,text/csv,application/xliff+xml"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void read(f);
        }}
      />
      <div role="status" aria-live="polite" className="text-sm">
        {error ? <p className="text-red-ink-800">{error}</p> : null}
        {done ? <p>{done}</p> : null}
      </div>
      {result ? (
        <section
          aria-labelledby="tr-preview"
          className="flex flex-col gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm"
          data-testid="translation-preview"
        >
          <h3 id="tr-preview" className="font-semibold">
            {t('designer.translations.preview', { file: result.file })}
          </h3>
          <ul className="list-disc pl-5">
            <li>{t('designer.translations.changes', { count: result.changes.length })}</li>
            {result.unknownKeys.length ? (
              <li>
                {t('designer.translations.unknown', { count: result.unknownKeys.length })}{' '}
                <span className="font-mono text-xs">
                  {result.unknownKeys.slice(0, 10).join(', ')}
                </span>
              </li>
            ) : null}
            {result.ignoredLanguages.length ? (
              <li>
                {t('designer.translations.ignored', { langs: result.ignoredLanguages.join(', ') })}
              </li>
            ) : null}
            <li>{t('designer.translations.missing', { count: result.missing.length })}</li>
          </ul>
          {result.changes.length ? (
            // A table from 600 px (the key and the language fixed while it scrolls); on a phone
            // one card per text: the key and its language, then now and from the file.
            <div className="max-h-96 overflow-y-auto rounded border border-slate-200 bg-white max-sm:border-0 max-sm:bg-transparent">
              <DataTable
                label={t('designer.translations.changesTable')}
                className=""
                rows={result.changes.slice(0, PREVIEW_ROWS)}
                rowKey={(c) => `${c.key}:${c.lang}`}
                rowLabel={(c) => `${c.key} (${c.lang})`}
                columns={[
                  {
                    id: 'key',
                    header: t('designer.translations.key'),
                    sticky: 'start',
                    className: 'font-mono',
                    cell: (c) => c.key,
                  },
                  {
                    id: 'lang',
                    header: t('designer.translations.lang'),
                    card: 'status',
                    cell: (c) => c.lang,
                  },
                  {
                    id: 'before',
                    header: t('designer.translations.before'),
                    maxWidth: '20rem',
                    className: 'text-slate-600',
                    cell: (c) => c.from || '—',
                  },
                  {
                    id: 'after',
                    header: t('designer.translations.after'),
                    maxWidth: '20rem',
                    cell: (c) => c.to,
                  },
                ]}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={smallBtn}
              disabled={!result.changes.length}
              onClick={() => {
                change(result.questionnaire);
                setDone({
                  key: 'designer.translations.applied',
                  vars: { count: result.changes.length },
                });
                setResult(null);
              }}
            >
              {t('designer.translations.apply', { count: result.changes.length })}
            </button>
            <button type="button" className={smallBtn} onClick={() => setResult(null)}>
              {t('designer.translations.cancel')}
            </button>
          </div>
        </section>
      ) : null}
    </Group>
  );
}
