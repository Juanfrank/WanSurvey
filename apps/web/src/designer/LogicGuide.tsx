import type { LogicSyntaxError } from '@wansurvey/logic';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { localiseDiagnostic } from '../i18n-messages.js';
import { Button } from '../routes/ui.js';
import { Dialog } from '../ui/Dialog.js';
import { smallBtn } from '../ui/fields.js';

/**
 * A syntax error of an expression in the interface language, with the bit of the expression
 * where it is ("cerca de «y»") rather than a character count.
 */
export function syntaxErrorText(
  t: TFunction,
  error: Pick<LogicSyntaxError, 'message' | 'span' | 'msg'>,
  src: string,
): string {
  const message = localiseDiagnostic(t, {
    message: error.message,
    msg: error.msg ?? { id: 'syntax', params: { at: error.span.start + 1 } },
  });
  const near = src.slice(error.span.start, Math.max(error.span.end, error.span.start + 1)).trim();
  return near && error.msg ? t('designer.cond.syntaxNear', { message, near }) : message;
}

/**
 * For a Spanish connective written where the language's own goes (`y` for `and`): a button that
 * puts the right word in its place.
 */
export function SyntaxFix({
  error,
  src,
  onFix,
}: {
  error: Pick<LogicSyntaxError, 'span' | 'msg'>;
  src: string;
  onFix(next: string): void;
}) {
  const { t } = useTranslation();
  if (error.msg?.id !== 'syntax_word') return null;
  const { word, use } = error.msg.params as { word: string; use: string };
  return (
    <button
      type="button"
      className={smallBtn}
      onClick={() => onFix(`${src.slice(0, error.span.start)}${use}${src.slice(error.span.end)}`)}
    >
      {t('designer.cond.fixWord', { word, use })}
    </button>
  );
}

/** The guide's sections and rows: each row is an example (`designer.guide.code.<row>`) and what it means (`designer.guide.rows.<row>`). */
const GUIDE: { section: string; rows: string[] }[] = [
  { section: 'compare', rows: ['eq', 'ne', 'order', 'in', 'notIn', 'between'] },
  { section: 'combine', rows: ['and', 'or', 'not', 'brackets'] },
  { section: 'values', rows: ['number', 'text', 'date', 'case', 'roster'] },
  {
    section: 'functions',
    rows: [
      'answered',
      'contains',
      'count',
      'length',
      'special',
      'age',
      'datediff',
      'today',
      'sum',
      'round',
      'rosterCount',
      'any',
      'matches',
      'label',
    ],
  },
];

/**
 * "Logic language guide": a link that opens, inside the designer, what can be written in a
 * condition or formula, with examples. The reference for developers is docs/logic-language.md.
 */
export function LogicGuideLink() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="touch-link text-indigo-ink-700 underline"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {t('designer.guide.open')}
      </button>
      {open ? (
        <Dialog
          title={t('designer.guide.title')}
          onClose={() => setOpen(false)}
          closeLabel={t('common.close')}
          footer={
            <Button type="button" onClick={() => setOpen(false)}>
              {t('common.close')}
            </Button>
          }
        >
          <div className="flex max-w-prose flex-col gap-4 text-sm" data-testid="logic-guide">
            <p>{t('designer.guide.intro')}</p>
            {GUIDE.map((g) => (
              <section key={g.section} aria-labelledby={`guide-${g.section}`}>
                <h3 id={`guide-${g.section}`} className="mb-1 font-semibold">
                  {t(`designer.guide.sections.${g.section}`)}
                </h3>
                <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,16rem)_1fr]">
                  {g.rows.map((key) => (
                    <div key={key} className="contents">
                      <dt>
                        <code className="break-words">{t(`designer.guide.code.${key}`)}</code>
                      </dt>
                      <dd className="mb-1 text-slate-700 sm:mb-0">
                        {t(`designer.guide.rows.${key}`)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
            <p className="text-slate-700">{t('designer.guide.empty')}</p>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
