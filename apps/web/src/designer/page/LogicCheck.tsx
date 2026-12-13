import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DiagnosticsPanel } from '../../preview/panels.js';
import { Button } from '../../routes/ui.js';
import { smallBtn } from '../../ui/fields.js';
import { type DraftApi } from '../useDraft.js';
import { localiseDiagnostic } from '../../i18n-messages.js';
import { rulePlace } from '../rulePlace.js';

/**
 * "Check the logic": runs the questionnaire's checks and answers in a floating bubble, either
 * that all is well or with the problems, a link to each item and a switch that marks the items
 * with problems on the routing map.
 */
export function LogicCheck({
  diagnostics,
  highlight,
  onHighlight,
  onGoTo,
}: {
  diagnostics: DraftApi['diagnostics'];
  highlight: boolean;
  onHighlight(on: boolean): void;
  onGoTo(id: string): void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const errors = diagnostics.filter((x) => x.severity === 'error').length;
  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return (
    <div className="relative flex flex-wrap items-center gap-3">
      <Button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {t('designer.routing.check')}
      </Button>
      {highlight ? (
        <button type="button" className={smallBtn} onClick={() => onHighlight(false)}>
          {t('designer.routing.unhighlight')}
        </button>
      ) : null}
      {open ? (
        <div
          ref={ref}
          tabIndex={-1}
          role="dialog"
          aria-label={t('designer.routing.checkTitle')}
          className={`absolute left-0 top-full z-30 mt-2 w-[min(32rem,calc(100vw-2rem))] rounded-xl border bg-white p-4 shadow-xl focus:outline-none ${
            diagnostics.length
              ? errors
                ? 'border-red-200'
                : 'border-amber-200'
              : 'border-emerald-200'
          }`}
          data-testid="logic-check"
        >
          <span
            aria-hidden
            className="absolute -top-1.5 left-6 size-3 rotate-45 border-l border-t border-inherit bg-white"
          />
          {diagnostics.length === 0 ? (
            <p className="flex items-center gap-2 font-medium text-emerald-ink-800">
              <span aria-hidden>✓</span> {t('designer.routing.allGood')}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <DiagnosticsPanel diagnostics={diagnostics} />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="touch-link text-sm font-medium text-indigo-ink-700 underline"
                  onClick={() => {
                    onHighlight(true);
                    setOpen(false);
                  }}
                >
                  {t('designer.routing.highlight')}
                </button>
              </div>
              <ul tabIndex={0} className="flex max-h-48 flex-col gap-1 overflow-auto text-sm">
                {diagnostics
                  .flatMap((x) => (x.itemId ? [{ ...x, itemId: x.itemId }] : []))
                  .map((x, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        className="touch-link text-left text-indigo-ink-700 underline"
                        onClick={() => onGoTo(x.itemId)}
                      >
                        {t('designer.goTo', { id: x.itemId })}
                      </button>{' '}
                      <span
                        className={
                          x.severity === 'error' ? 'text-red-ink-800' : 'text-amber-ink-800'
                        }
                      >
                        {localiseDiagnostic(t, x)}
                        {rulePlace(t, x.field)
                          ? ` ${t('designer.rule.in', { place: rulePlace(t, x.field) })}`
                          : null}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="mt-3 flex justify-end">
            <button type="button" className={smallBtn} onClick={() => setOpen(false)}>
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
