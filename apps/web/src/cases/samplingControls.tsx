import { type PlanCheck } from '@wansurvey/logic';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { controlCls } from '../designer/fields.js';
import { Card } from '../routes/ui.js';

export const sevCls: Record<PlanCheck['severity'], string> = {
  error: 'border-red-200 bg-red-50 text-red-ink-900',
  warning: 'border-amber-200 bg-amber-50 text-amber-ink-900',
  info: 'border-sky-200 bg-sky-50 text-sky-ink-900',
};
export const sevIcon: Record<PlanCheck['severity'], string> = {
  error: '✕',
  warning: '!',
  info: 'i',
};

export function Layer({
  title,
  help,
  children,
  testId,
}: {
  title: string;
  help: string;
  children: ReactNode;
  testId: string;
}) {
  const id = useId();
  return (
    <Card>
      <section
        id={testId}
        aria-labelledby={id}
        className="flex scroll-mt-20 flex-col gap-4"
        data-testid={testId}
      >
        <div>
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          <p className="text-sm text-slate-600">{help}</p>
        </div>
        {children}
      </section>
    </Card>
  );
}

/**
 * An (i) next to a term: on hover, focus or tap it explains the term and the usual standard
 * (`cases.sampling.tips.<id>`). The explanation is the button's description for screen readers.
 * The target is 24 x 24 px (WCAG 2.5.8) around a 16 px glyph; the bubble stays open while the
 * pointer is over it and Escape closes it wherever the pointer is (WCAG 1.4.13).
 *
 * Elsewhere, `text` gives the explanation itself (a page's introduction beside its title, the
 * help of a card beside its heading): `<InfoTip id="users" term={t('team.title')} text={…} />`.
 * `align="start"` opens the bubble from the (i) to the right, for an (i) near the left edge;
 * `align="end"` opens it to the left, for an (i) near the right edge (of a dialog, say).
 */
export function InfoTip({
  id,
  term,
  text,
  align = 'center',
}: {
  id: string;
  term: string;
  text?: ReactNode;
  align?: 'center' | 'start' | 'end';
}) {
  const { t } = useTranslation();
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const std = text ? '' : t(`cases.sampling.tips.${id}.std`, { defaultValue: '' });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  // The bubble stays on screen: moved sideways (`dx`) when it would cross the window's left or
  // right edge, and opened above the (i) (`up`) when there is no room under it but there is
  // above. Measured again when the window changes size (a phone turned) or something scrolls.
  const wrap = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState({ dx: 0, up: false });
  const place = useCallback(() => {
    const b = bubble.current;
    const w = wrap.current;
    if (!b || !w) return;
    const r = b.getBoundingClientRect();
    const a = w.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const below = window.innerHeight - a.bottom;
    const up = r.height > below - 8 && a.top > below;
    setFit((f) => {
      // Where it would be without the shift already applied.
      const left = r.left - f.dx;
      const right = r.right - f.dx;
      const dx = Math.round(
        left < 8 ? 8 - left : right > vw - 8 ? Math.max(8 - left, vw - 8 - right) : 0,
      );
      return f.dx === dx && f.up === up ? f : { dx, up };
    });
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    // A resize is measured again once the page has settled into it (a drawer that turns full
    // screen, a touch screen's larger buttons), and so is a change of the bubble's or the line's
    // size (other words, another language) that comes with no resize at all.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    for (const el of [bubble.current, wrap.current?.parentElement, document.body]) {
      if (el) ro?.observe(el);
    }
    window.addEventListener('resize', place);
    window.addEventListener('resize', later);
    window.addEventListener('scroll', place, true);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);
  return (
    <span
      ref={wrap}
      className="relative ml-0.5 inline-flex align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="group inline-flex size-6 shrink-0 items-center justify-center rounded-full"
        aria-label={t('cases.sampling.tip.label', { term })}
        aria-describedby={tipId}
        aria-expanded={open}
        data-tip={id}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          // A pointer click comes after hover and focus have already opened it: keep it open
          // (toggling would close it at once). Enter or Space (detail 0) toggles; Escape,
          // leaving or moving the focus away closes it.
          if (e.detail > 0) setOpen(true);
          else setOpen((o) => !o);
        }}
      >
        <span
          aria-hidden
          className="inline-flex size-4 items-center justify-center rounded-full border border-slate-500 font-serif text-xs font-bold italic leading-none text-slate-700 group-hover:border-indigo-600 group-hover:text-indigo-ink-700"
        >
          i
        </span>
      </button>
      {/* The padding, not a margin, bridges the gap so the pointer can move onto the bubble. */}
      <span
        ref={bubble}
        role="tooltip"
        id={tipId}
        hidden={!open}
        style={fit.dx ? { transform: `translateX(${fit.dx}px)` } : undefined}
        data-tip-up={fit.up || undefined}
        className={`absolute z-30 w-72 max-w-[calc(100vw-2rem)] ${fit.up ? 'bottom-full pb-1' : 'top-full pt-1'} ${align === 'start' ? '-left-2' : align === 'end' ? '-right-2' : 'left-1/2 -translate-x-1/2'}`}
      >
        <span className="block rounded-lg border border-slate-200 bg-white p-3 text-left text-sm font-normal not-italic leading-relaxed text-slate-700 shadow-lg">
          <span className="block">{text ?? t(`cases.sampling.tips.${id}.text`)}</span>
          {std ? (
            <span className="mt-1.5 block">
              <strong className="font-semibold text-slate-900">
                {t('cases.sampling.tip.standard')}
              </strong>{' '}
              {std}
            </span>
          ) : null}
        </span>
      </span>
    </span>
  );
}

/** A choice among cards (radio group), each with a short explanation. */
export function Choice<T extends string>({
  legend,
  tip,
  value,
  options,
  onChange,
  disabled,
  columns = 2,
}: {
  legend: string;
  tip?: string;
  value: T;
  options: { value: T; label: string; hint?: string; tip?: string }[];
  onChange(v: T): void;
  disabled?: boolean;
  columns?: number;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-2 text-sm font-medium text-slate-700">
        {legend}
        {tip ? <InfoTip id={tip} term={legend} /> : null}
      </legend>
      {/* One card per row on a phone, two on a tablet; on a wide screen as many as fit. */}
      <div
        className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(var(--choice-min),1fr))]"
        style={{ '--choice-min': `${columns > 2 ? 12 : 16}rem` } as CSSProperties}
      >
        {options.map((o) => (
          <div key={o.value} className="relative min-w-0">
            <label className="flex h-full min-h-12 cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-white p-3 pr-9 text-sm has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50">
              <input
                type="radio"
                name={name}
                className="mt-0.5"
                checked={value === o.value}
                onChange={() => onChange(o.value)}
              />
              <span className="min-w-0">
                <span className="block font-medium">{o.label}</span>
                {/* One line; the whole hint stays in the text (screen readers read it) and in
                    the (i) beside the card. */}
                {o.hint ? (
                  <span className="line-clamp-1 text-xs text-slate-600" title={o.hint}>
                    {o.hint}
                  </span>
                ) : null}
              </span>
            </label>
            {o.tip || o.hint ? (
              <span className="absolute right-1.5 top-1.5">
                {o.tip ? (
                  <InfoTip id={o.tip} term={o.label} align="end" />
                ) : (
                  <InfoTip id={`choice-${o.value}`} term={o.label} text={o.hint} align="end" />
                )}
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

export function YesNo({
  label,
  tip,
  value,
  onChange,
  disabled,
}: {
  label: string;
  tip?: string;
  value: boolean;
  onChange(v: boolean): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const name = useId();
  return (
    <fieldset disabled={disabled} className="flex flex-wrap items-center gap-3 text-sm">
      <legend className="mb-1 w-full font-medium text-slate-700">
        {label}
        {tip ? <InfoTip id={tip} term={label} /> : null}
      </legend>
      {[true, false].map((v) => (
        <label key={String(v)} className="flex items-center gap-1.5">
          <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
          {v ? t('cases.sampling.yes') : t('cases.sampling.no')}
        </label>
      ))}
    </fieldset>
  );
}

export function Num({
  label,
  tip,
  value,
  onChange,
  step = 'any',
  min,
  max,
  percent,
  disabled,
}: {
  label: string;
  tip?: string;
  value: number | null;
  onChange(v: number | null): void;
  step?: string;
  min?: number;
  max?: number;
  /** Shown and typed as a percentage (0.05 ↔ 5). */
  percent?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  const shown =
    value === null ? '' : percent ? String(Math.round(value * 10000) / 100) : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="flex items-center">
        <label htmlFor={id} className="font-medium text-slate-700">
          {label}
        </label>
        {tip ? <InfoTip id={tip} term={label} /> : null}
      </span>
      <span className="relative flex items-center">
        <input
          id={id}
          className={`${controlCls} w-full tabular-nums ${percent ? 'pr-7' : ''}`}
          inputMode="decimal"
          value={text}
          disabled={disabled}
          step={step}
          {...(min !== undefined ? { min } : {})}
          {...(max !== undefined ? { max } : {})}
          onChange={(e) => {
            setText(e.target.value);
            const n = Number(e.target.value.replace(',', '.'));
            if (e.target.value.trim() === '') onChange(null);
            else if (Number.isFinite(n)) onChange(percent ? n / 100 : n);
          }}
        />
        {percent ? (
          <span aria-hidden className="pointer-events-none absolute right-2.5 text-slate-500">
            %
          </span>
        ) : null}
      </span>
    </div>
  );
}

export function VarSelect({
  label,
  tip,
  value,
  fields,
  onChange,
  disabled,
}: {
  label: string;
  tip?: string;
  value: string;
  fields: string[];
  onChange(v: string): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="flex items-center">
        <label htmlFor={id} className="font-medium text-slate-700">
          {label}
        </label>
        {tip ? <InfoTip id={tip} term={label} /> : null}
      </span>
      <select
        id={id}
        className={`${controlCls} w-auto max-w-full`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{t('cases.sampling.none')}</option>
        {fields.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
    </div>
  );
}
