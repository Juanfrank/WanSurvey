import { type PlanCheck } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sevCls, sevIcon } from '../samplingControls.js';

const STEPS = ['layer1', 'layer2', 'layer3', 'layer4'] as const;

/**
 * A sticky index of the layers, with the state of the checks always in view (H29): what
 * blocks the selection is visible without scrolling to the end of the page. Always one line
 * (R10): the four steps on a wide screen; below 1024 px "Step 2 of 4 · Design ▾", which opens
 * the list to jump to another step. Sticky in the flow, so it keeps its own height and the
 * layers' `scroll-mt` keeps a jumped-to title out from under it.
 */
export function StepIndex({ checks }: { checks: PlanCheck[] }) {
  const { t } = useTranslation();
  const errors = checks.filter((c) => c.severity === 'error').length;
  const warnings = checks.filter((c) => c.severity === 'warning').length;
  const tone = errors ? sevCls.error : warnings ? sevCls.warning : sevCls.info;
  const nav = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  // The step being read: the last layer whose top has passed under the index.
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      // A jump to a step leaves its title `scroll-mt-20` (80 px) from the top: still "passed".
      const below = Math.max((nav.current?.getBoundingClientRect().bottom ?? 0) + 16, 96);
      // At the end of the page a short last layer never reaches the top: the last one in view.
      const end =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let at = 0;
      STEPS.forEach((_, i) => {
        const layer = document.getElementById(`layer-${i + 1}`);
        const top = layer?.getBoundingClientRect().top;
        if (top !== undefined && top <= (end ? window.innerHeight - 48 : below)) at = i;
      });
      setCurrent(at);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', later, { passive: true, capture: true });
    window.addEventListener('resize', later);
    // Layers grow and shrink without a scroll (help unfolded, a row added): measured again.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    resized?.observe(document.body);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      resized?.disconnect();
    };
  }, []);
  // The open list closes with Escape or a press outside it (not when the window turns).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  const sev = errors ? 'error' : warnings ? 'warning' : 'info';
  const summary =
    (errors
      ? t('cases.sampling.summary.errors', { count: errors })
      : t('cases.sampling.summary.ok')) +
    (warnings ? ` · ${t('cases.sampling.summary.warnings', { count: warnings })}` : '');
  return (
    <nav
      ref={nav}
      aria-label={t('cases.sampling.index')}
      className="sticky top-0 z-20 -mx-1 flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-2 py-1 text-sm shadow-sm backdrop-blur"
      data-testid="sampling-index"
    >
      <ol className="hidden min-w-0 flex-wrap gap-y-1 lg:flex">
        {STEPS.map((k, i) => (
          <li key={k}>
            <a
              href={`#layer-${i + 1}`}
              className="inline-block whitespace-nowrap rounded-md px-1 py-1 font-medium text-indigo-ink-700 hover:bg-indigo-50"
            >
              {t(`cases.sampling.${k}`)}
            </a>
          </li>
        ))}
      </ol>
      <div ref={menu} className="relative min-w-0 lg:hidden">
        <button
          type="button"
          className="inline-flex min-h-10 max-w-full items-center gap-1 rounded-md px-1.5 font-medium text-indigo-ink-700 hover:bg-indigo-50 pointer-coarse:min-h-11"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          data-testid="sampling-step"
        >
          <span className="truncate">
            {t('cases.sampling.stepOf', { n: current + 1, total: STEPS.length })} ·{' '}
            {t(`cases.sampling.stepShort.${must(STEPS[current], `sampling step ${current}`)}`)}
          </span>
          <span aria-hidden className="text-xs">
            ▾
          </span>
        </button>
        <ol
          id={listId}
          hidden={!open}
          className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
        >
          {STEPS.map((k, i) => (
            <li key={k}>
              <a
                href={`#layer-${i + 1}`}
                aria-current={i === current ? 'step' : undefined}
                className="flex min-h-11 items-center rounded-md px-3 font-medium text-indigo-ink-700 hover:bg-indigo-50 aria-[current=step]:bg-indigo-50"
                onClick={() => setOpen(false)}
              >
                {t(`cases.sampling.${k}`)}
              </a>
            </li>
          ))}
        </ol>
      </div>
      <a
        href="#sp-checks"
        className={`ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 ${tone}`}
        data-testid="checks-summary"
        data-errors={errors}
        data-warnings={warnings}
      >
        <span aria-hidden className="font-bold">
          {sevIcon[sev]}
        </span>
        {/* On a phone only the sign and the number; the words stay for screen readers. */}
        <span className="sr-only sm:not-sr-only">{summary}</span>
        {errors || warnings ? (
          <span aria-hidden className="tabular-nums sm:hidden">
            {errors || warnings}
          </span>
        ) : null}
        <span className="sr-only">{t('cases.sampling.summary.see')}</span>
      </a>
    </nav>
  );
}
