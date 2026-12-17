import { isSpecial, type RenderedOption } from '@wansurvey/logic';
import type { AnswerValue, Question } from '@wansurvey/schema';
import { MAX_TEXT_ANSWER } from '@wansurvey/schema/constants';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { canAnimate, mediaQuery } from './dom.js';
import { RENDERER_NS } from './i18n.js';
import { useRendererNote, type RendererNote } from './note.js';
import { scaleColor } from './scaleColors.js';
import { pick } from './text.js';

/** Shared props of every answer control. */
export interface ControlProps {
  question: Question;
  options: RenderedOption[];
  value: AnswerValue;
  onChange(value: AnswerValue): void;
  /** The visible question heading; choice controls render it as the fieldset legend. */
  heading: ReactNode;
  /** id of the element describing errors/help, for aria-describedby. */
  describedBy?: string;
  /** The answer has an error (not just a warning): fields carry aria-invalid. */
  invalid?: boolean;
  /** Interviewer modes show option codes (they can be typed). */
  showCodes: boolean;
  /** Respondent mode on touch devices: larger targets. */
  touch: boolean;
  /**
   * The respondent answers on their own device (CAWI): an e-mail or phone question lets the
   * browser fill in theirs (WCAG 1.3.5). Off on an interviewer's device, where it would offer
   * the interviewer's or a previous respondent's.
   */
  ownDevice?: boolean;
  displayAs?: string;
  lang: string;
  /** The questionnaire's default language, the fallback of a text missing in `lang`. */
  defaultLang?: string;
  /**
   * Interviewer modes, on questions with skips or end rules: where each answer leads
   * ("skips to A5", "ends the interview"), by option code.
   */
  routes?: Record<string, RouteHint>;
}

export interface RouteHint {
  text: string;
  /** next: carries on; jump: skips ahead; end: ends the interview. */
  tone: 'next' | 'jump' | 'end';
}

const toneCls: Record<RouteHint['tone'], string> = {
  next: 'border-slate-200 bg-slate-50 text-slate-600',
  jump: 'border-sky-200 bg-sky-50 text-sky-ink-900',
  end: 'border-red-200 bg-red-50 text-red-ink-800',
};

/** The route of an answer, after its label (see OptionText) or its run of scale points. */
function RouteTag({ hint }: { hint: RouteHint | undefined }) {
  if (!hint) return null;
  return (
    <span
      className={`max-w-full rounded-full border px-2 py-0.5 text-xs ${toneCls[hint.tone]}`}
      data-route={hint.tone}
    >
      <span aria-hidden>→ </span>
      {hint.text}
    </span>
  );
}

/**
 * An option's label and, for interviewers, where it leads. The label keeps the width: a route
 * that does not fit beside it goes on the line below. A route that may not shrink would leave
 * the label a letter wide on a phone (labels may break anywhere, see styles.css), one letter
 * under another.
 */
function OptionText({ label, hint }: { label: string; hint: RouteHint | undefined }) {
  if (!hint) return <span>{label}</span>;
  return (
    <span className="flex grow flex-wrap items-center gap-x-3 gap-y-1" data-option-text>
      <span className="grow">{label}</span>
      <RouteTag hint={hint} />
    </span>
  );
}

const optionBox = (touch: boolean) =>
  [
    // relative: a visually hidden input (buttons, scale points) stays inside its own box.
    'relative flex items-center gap-3 rounded-lg border border-slate-300 bg-white px-3 text-left',
    'has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus',
    // A finger on a tablet laid out wide (`touch` false) still gets 48 px.
    touch ? 'min-h-12 py-2 text-base' : 'min-h-10 py-1.5 pointer-coarse:min-h-12',
    'cursor-pointer hover:border-slate-400',
  ].join(' ');

const inputCls =
  'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base focus:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-red-600';

function Code({ code, show }: { code: string | number; show: boolean }) {
  if (!show) return null;
  return (
    <span className="min-w-8 shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-center font-mono text-sm text-slate-700">
      {code}
    </span>
  );
}

function Fieldset({
  heading,
  children,
  describedBy,
}: {
  heading: ReactNode;
  children: ReactNode;
  describedBy?: string;
}) {
  return (
    <fieldset aria-describedby={describedBy} className="min-w-0">
      <legend className="mb-3 w-full">{heading}</legend>
      {children}
    </fieldset>
  );
}

// ---------------------------------------------------------------------------

/** Lists this long get a search box above them. */
const SEARCH_FROM = 8;

const norm = (x: string) =>
  x
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Options whose label (accents ignored) or code contains the typed text. */
function filterOptions(options: RenderedOption[], query: string): RenderedOption[] {
  const q = norm(query.trim());
  if (!q) return options;
  return options.filter((o) => norm(o.label).includes(q) || String(o.code) === query.trim());
}

/** The search box over a long list of options. */
function OptionSearch({
  value,
  onChange,
  count,
  total,
}: {
  value: string;
  onChange(v: string): void;
  count: number;
  total: number;
}) {
  const { t } = useTranslation(RENDERER_NS);
  const id = useId();
  return (
    <div className="mb-2 flex flex-col gap-1">
      <label htmlFor={id} className="sr-only">
        {t('question.searchOptions')}
      </label>
      <input
        id={id}
        type="search"
        className={`${inputCls} max-w-md`}
        placeholder={t('question.searchOptions')}
        value={value}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        data-option-search
      />
      <span className="text-xs text-slate-600" aria-live="polite">
        {value.trim() ? t('question.optionsShown', { count, total }) : ''}
      </span>
    </div>
  );
}

/**
 * A dropdown with free-text search (combobox): typing filters the options by label or code,
 * ↑↓ move, Enter picks, Escape closes; the chosen option shows in the field.
 */
function SearchableSelect(p: ControlProps & { selected: string | number | null }) {
  const { t } = useTranslation(RENDERER_NS);
  const id = useId();
  const listId = `${id}-list`;
  const current = p.options.find(
    (o) => p.selected !== null && String(o.code) === String(p.selected),
  );
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = filterOptions(p.options, text);
  const pickOption = (o: RenderedOption) => {
    p.onChange(o.code);
    setText('');
    setOpen(false);
  };
  return (
    <div>
      <label htmlFor={id} className="mb-3 block">
        {p.heading}
      </label>
      <div className="relative max-w-md">
        <input
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && list[active] ? `${listId}-${active}` : undefined}
          aria-describedby={p.describedBy}
          aria-invalid={p.invalid || undefined}
          className={inputCls}
          autoComplete="off"
          placeholder={
            current
              ? `${p.showCodes ? `${current.code} · ` : ''}${current.label}`
              : t('question.selectPlaceholder')
          }
          value={text}
          // Opens on a click, typing or the arrows, not on focus: the runner focuses the first
          // answer of a page, and a list opened then would cover the buttons below it.
          onClick={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              setActive((a) =>
                list.length
                  ? (a + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length
                  : 0,
              );
            } else if (e.key === 'Enter' && !e.shiftKey && open && list[active]) {
              e.preventDefault();
              e.stopPropagation();
              pickOption(list[active]);
            } else if (e.key === 'Escape' && open) {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          data-text-answer={open ? '' : undefined}
        />
        {current ? (
          <p className="mt-1 text-sm text-slate-700" data-testid="chosen-option">
            {t('question.chosen', {
              label: `${p.showCodes ? `${current.code} · ` : ''}${current.label}`,
            })}
          </p>
        ) : null}
        <ul
          id={listId}
          role="listbox"
          aria-label={t('question.searchOptions')}
          hidden={!open}
          className="absolute left-0 right-0 top-[2.75rem] z-20 max-h-64 overflow-y-auto rounded-md border border-slate-300 bg-white p-1 shadow-lg"
        >
          {list.length ? (
            list.map((o, i) => (
              <li
                key={String(o.code)}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={current?.code === o.code}
                className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 ${i === active ? 'bg-indigo-50' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickOption(o);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <Code code={o.code} show={p.showCodes} />
                <span>{o.label}</span>
              </li>
            ))
          ) : (
            <li
              role="option"
              aria-disabled="true"
              aria-selected={false}
              className="px-2 py-1.5 text-slate-500"
            >
              {t('question.noOptionMatch')}
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

export function SingleChoice(p: ControlProps) {
  const name = useId();
  const [query, setQuery] = useState('');
  const selected = isSpecial(p.value) ? null : (p.value as string | number | null);
  if (p.displayAs === 'dropdown') return <SearchableSelect {...p} selected={selected} />;
  const buttons = p.displayAs === 'buttons';
  const shown = filterOptions(p.options, query);
  return (
    <Fieldset heading={p.heading} describedBy={p.describedBy}>
      {p.options.length >= SEARCH_FROM ? (
        <OptionSearch
          value={query}
          onChange={setQuery}
          count={shown.length}
          total={p.options.length}
        />
      ) : null}
      <div className={buttons ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'flex flex-col gap-2'}>
        {shown.map((o) => (
          <label key={String(o.code)} className={optionBox(p.touch || buttons)}>
            <input
              type="radio"
              name={name}
              className={buttons ? 'sr-only' : 'size-4 shrink-0 accent-indigo-600'}
              value={String(o.code)}
              checked={selected !== null && String(selected) === String(o.code)}
              onChange={() => p.onChange(o.code)}
              // A second click on the chosen option clears it (radios cannot be unticked otherwise).
              onClick={() => {
                if (selected !== null && String(selected) === String(o.code)) p.onChange(null);
              }}
              data-code={String(o.code)}
            />
            <Code code={o.code} show={p.showCodes} />
            <OptionText label={o.label} hint={p.routes?.[String(o.code)]} />
          </label>
        ))}
      </div>
    </Fieldset>
  );
}

export function MultiChoice(p: ControlProps) {
  const [query, setQuery] = useState('');
  const selected = Array.isArray(p.value) ? (p.value as (string | number)[]) : [];
  const has = (c: string | number) => selected.some((s) => String(s) === String(c));
  const toggle = (o: RenderedOption) => {
    if (has(o.code)) return p.onChange(selected.filter((s) => String(s) !== String(o.code)));
    // Exclusive options ("None of these") replace the selection, and vice versa.
    if (o.exclusive) return p.onChange([o.code]);
    const exclusive = new Set(p.options.filter((x) => x.exclusive).map((x) => String(x.code)));
    return p.onChange([...selected.filter((s) => !exclusive.has(String(s))), o.code]);
  };
  const shown = filterOptions(p.options, query);
  return (
    <Fieldset heading={p.heading} describedBy={p.describedBy}>
      {p.options.length >= SEARCH_FROM ? (
        <OptionSearch
          value={query}
          onChange={setQuery}
          count={shown.length}
          total={p.options.length}
        />
      ) : null}
      <div className="flex flex-col gap-2">
        {shown.map((o) => (
          <label key={String(o.code)} className={optionBox(p.touch)}>
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-indigo-600"
              checked={has(o.code)}
              aria-invalid={p.invalid || undefined}
              onChange={() => toggle(o)}
              data-code={String(o.code)}
            />
            <Code code={o.code} show={p.showCodes} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </Fieldset>
  );
}

export function NumericInput(p: ControlProps & { onInvalid(note: RendererNote): void }) {
  const id = useId();
  const external = typeof p.value === 'number' ? String(p.value) : '';
  const [text, setText] = useState(external);
  useEffect(() => setText(external), [external]);
  const unit = p.question.unit;
  return (
    <div>
      <label htmlFor={id} className="mb-3 block">
        {p.heading}
      </label>
      <div className="flex max-w-xs items-center gap-2">
        <input
          id={id}
          className={inputCls}
          inputMode={p.question.decimals ? 'decimal' : 'numeric'}
          autoComplete="off"
          aria-describedby={p.describedBy}
          aria-invalid={p.invalid || undefined}
          value={text}
          onChange={(e) => {
            const raw = e.target.value;
            setText(raw);
            const normalised = raw.trim().replace(',', '.');
            if (normalised === '') {
              p.onInvalid(null);
              p.onChange(null);
            } else if (/^-?\d+(\.\d+)?$/.test(normalised)) {
              p.onInvalid(null);
              p.onChange(Number(normalised));
            } else {
              p.onInvalid({ key: 'validation.not_number' });
            }
          }}
        />
        {unit ? <span className="text-slate-600">{pick(unit, p.lang, p.defaultLang)}</span> : null}
      </div>
    </div>
  );
}

/** The `autocomplete` token of each text format, for the respondent's own device. */
const AUTOFILL: Record<NonNullable<Question['format']>, string> = { email: 'email', phone: 'tel' };

export function TextInput(p: ControlProps) {
  const id = useId();
  const value = typeof p.value === 'string' ? p.value : '';
  const long = (p.question.maxLength ?? 0) > 120;
  const common = {
    id,
    className: inputCls,
    'aria-describedby': p.describedBy,
    'aria-invalid': p.invalid || undefined,
    // Never more than the engine keeps, whatever the question allows.
    maxLength: Math.min(p.question.maxLength ?? MAX_TEXT_ANSWER, MAX_TEXT_ANSWER),
    value,
    // Enter stays in the text; the runner moves on with Ctrl+Enter.
    'data-text-answer': '',
  };
  const format = p.question.format;
  return (
    <div>
      <label htmlFor={id} className="mb-3 block">
        {p.heading}
      </label>
      {long ? (
        <textarea {...common} rows={4} onChange={(e) => p.onChange(e.target.value)} />
      ) : (
        <input
          {...common}
          type={format === 'email' ? 'email' : format === 'phone' ? 'tel' : 'text'}
          inputMode={format === 'email' ? 'email' : format === 'phone' ? 'tel' : undefined}
          autoComplete={(p.ownDevice && format && AUTOFILL[format]) || 'off'}
          onChange={(e) => p.onChange(e.target.value)}
        />
      )}
    </div>
  );
}

export function DateTimeInput(p: ControlProps) {
  const id = useId();
  if (p.question.type === 'date' && p.question.approximateDate) return <ApproximateDate {...p} />;
  const type = p.question.type === 'datetime' ? 'datetime-local' : p.question.type;
  // A time is hours and minutes (HH:MM): no seconds field, and its arrows move by one minute.
  const isTime = type === 'time';
  const value =
    typeof p.value === 'string'
      ? p.value.slice(0, type === 'datetime-local' ? 16 : isTime ? 5 : undefined)
      : '';
  return (
    <div>
      <label htmlFor={id} className="mb-3 block">
        {p.heading}
      </label>
      <input
        id={id}
        type={type}
        {...(isTime ? { step: 60 } : {})}
        className={`${inputCls} max-w-xs`}
        aria-describedby={p.describedBy}
        aria-invalid={p.invalid || undefined}
        value={value}
        onChange={(e) => p.onChange(e.target.value === '' ? null : e.target.value)}
      />
    </div>
  );
}

/** Day, month and year typed apart, where 00 stands for an unknown day or month. */
function ApproximateDate(p: ControlProps) {
  const { t } = useTranslation(RENDERER_NS);
  const id = useId();
  const parts = typeof p.value === 'string' ? p.value.split('-') : [];
  const [d, setD] = useState(parts[2] ?? '');
  const [m, setM] = useState(parts[1] ?? '');
  const [y, setY] = useState(parts[0] ?? '');
  useEffect(() => {
    const now = typeof p.value === 'string' ? p.value.split('-') : [];
    setY(now[0] ?? '');
    setM(now[1] ?? '');
    setD(now[2] ?? '');
  }, [p.value]);
  const emit = (dd: string, mm: string, yy: string) => {
    if (/^\d{4}$/.test(yy) && /^\d{1,2}$/.test(mm) && /^\d{1,2}$/.test(dd))
      p.onChange(`${yy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`);
    else if (!dd && !mm && !yy) p.onChange(null);
  };
  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
    width: string,
    max: number,
    which: 'd' | 'm' | 'y',
  ) => (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <input
        className={`${inputCls} ${width} font-mono`}
        inputMode="numeric"
        maxLength={max}
        autoComplete="off"
        value={value}
        aria-describedby={`${id}-hint${p.describedBy ? ` ${p.describedBy}` : ''}`}
        aria-invalid={p.invalid || undefined}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, '').slice(0, max);
          set(v);
          emit(which === 'd' ? v : d, which === 'm' ? v : m, which === 'y' ? v : y);
        }}
      />
    </label>
  );
  return (
    <fieldset aria-describedby={p.describedBy}>
      <legend className="mb-3">{p.heading}</legend>
      <div className="flex flex-wrap items-end gap-2">
        {field(t('paper.day'), d, setD, 'w-16', 2, 'd')}
        {field(t('paper.month'), m, setM, 'w-16', 2, 'm')}
        {field(t('paper.year'), y, setY, 'w-24', 4, 'y')}
      </div>
      <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600">
        {t('paper.approx')}
      </p>
    </fieldset>
  );
}

/** A scale question's points, given apart: a scale question may come without them. */
export function Scale(p: ControlProps & { scale: NonNullable<Question['scale']> }) {
  const { t } = useTranslation(RENDERER_NS);
  const id = useId();
  const { scale } = p;
  const minLabel = pick(scale.minLabel, p.lang, p.defaultLang);
  const maxLabel = pick(scale.maxLabel, p.lang, p.defaultLang);
  const value = typeof p.value === 'number' ? p.value : null;
  const [typed, setTyped] = useState(value === null ? '' : String(value));
  useEffect(() => setTyped(value === null ? '' : String(value)), [value]);
  if (scale.style === 'slider') {
    const step = scale.step ?? 1;
    return (
      <div>
        <label htmlFor={id} className="mb-3 block">
          {p.heading}
        </label>
        <div className="flex max-w-xl items-center gap-3">
          <span className="shrink-0 text-sm tabular-nums text-slate-600" aria-hidden="true">
            {scale.min}
          </span>
          <input
            id={id}
            type="range"
            className="w-full accent-indigo-600"
            min={scale.min}
            max={scale.max}
            step={step}
            value={value ?? scale.min}
            aria-valuetext={value === null ? t('question.notSet') : String(value)}
            aria-describedby={p.describedBy}
            aria-invalid={p.invalid || undefined}
            onChange={(e) => p.onChange(Number(e.target.value))}
          />
          <span className="shrink-0 text-sm tabular-nums text-slate-600" aria-hidden="true">
            {scale.max}
          </span>
        </div>
        {minLabel || maxLabel ? (
          <div
            className="mt-1 flex max-w-xl justify-between gap-4 text-sm text-slate-600"
            aria-hidden="true"
          >
            <span>{minLabel}</span>
            <span>{maxLabel}</span>
          </div>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor={`${id}-typed`} className="text-slate-700">
            {t('question.sliderType', { min: scale.min, max: scale.max })}
          </label>
          <input
            id={`${id}-typed`}
            className={`${inputCls} w-24`}
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            aria-describedby={p.describedBy}
            aria-invalid={p.invalid || undefined}
            onChange={(e) => {
              setTyped(e.target.value);
              const n = Number(e.target.value.trim().replace(',', '.'));
              if (e.target.value.trim() === '') p.onChange(null);
              else if (Number.isFinite(n) && n >= scale.min && n <= scale.max) p.onChange(n);
            }}
          />
          <span className="text-slate-600" aria-live="polite">
            {value === null ? t('question.notSet') : t('question.sliderValue', { value })}
          </span>
        </div>
      </div>
    );
  }
  const points: number[] = [];
  for (let n = scale.min; n <= scale.max; n += scale.step ?? 1) points.push(n);
  const name = `${id}-scale`;
  const layout = scaleLayout(points.length);
  // On a narrow list the ends' words go with their points instead of under the row.
  const endWords = (n: number) =>
    layout.stacks && ((n === scale.min && minLabel) || (n === scale.max && maxLabel)) ? (
      <span className="ml-2 hidden font-normal @max-[18.375rem]:inline" aria-hidden="true">
        {n === scale.min ? minLabel : maxLabel}
      </span>
    ) : null;
  return (
    <Fieldset heading={p.heading} describedBy={p.describedBy}>
      <div className="@container">
        {/* One equal column per point across the whole width, so the ends line up with their labels.
          A scale of more than 7 points would leave each under 44 px on a phone (0–10: about
          21 px at 320 px): it takes two rows where they fit, else one point under another. */}
        <div
          className={`grid gap-1.5 ${layout.className}`}
          style={layout.style}
          data-scale={scale.style}
          data-palette={scale.palette}
          data-layout={layout.stacks ? 'responsive' : 'row'}
        >
          {points.map((n) => {
            const c = scaleColor(scale.palette, n, scale.min, scale.max);
            const on = value === n;
            return (
              <label
                key={n}
                className={`relative flex ${p.touch ? 'h-12' : 'h-10 pointer-coarse:h-12'} min-w-0 cursor-pointer items-center justify-center rounded-md border font-medium tabular-nums has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus ${
                  c
                    ? on
                      ? 'ring-2 ring-offset-1 ring-slate-900'
                      : ''
                    : 'border-slate-300 bg-white has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-600 has-[:checked]:text-on-fill'
                }`}
                style={
                  c
                    ? on
                      ? { background: c.fill, borderColor: c.border, color: c.ink }
                      : { background: c.tint, borderColor: c.border }
                    : undefined
                }
              >
                <input
                  type="radio"
                  name={name}
                  className="sr-only"
                  checked={on}
                  onChange={() => p.onChange(n)}
                  onClick={() => {
                    if (on) p.onChange(null);
                  }}
                  data-code={String(n)}
                  aria-label={
                    n === scale.min && minLabel
                      ? `${n} – ${minLabel}`
                      : n === scale.max && maxLabel
                        ? `${n} – ${maxLabel}`
                        : String(n)
                  }
                />
                {n}
                {endWords(n)}
              </label>
            );
          })}
        </div>
        {minLabel || maxLabel ? (
          <div
            className={`mt-1 flex justify-between gap-4 text-sm text-slate-600 ${layout.stacks ? '@max-[18.375rem]:hidden' : ''}`}
            aria-hidden="true"
          >
            <span>{minLabel}</span>
            <span className="text-right">{maxLabel}</span>
          </div>
        ) : null}
      </div>
      {p.routes ? <ScaleRoutes points={points} routes={p.routes} /> : null}
    </Fieldset>
  );
}

/** Points a scale keeps in one row at any width (as many as fit a phone's at a squeeze). */
export const SCALE_ROW_POINTS = 7;

/**
 * How a scale's points are laid out, by the width of the question (a container query, so the
 * preview's phone frame shows what a phone does), never under 44 px a point (2.75rem, with
 * 0.375rem between): up to 7 points, one row; up to 11 (0–10), one row from 34rem (11 points of
 * 44 px), two rows from 18.375rem (6 columns of 44 px) and below that one point under another;
 * more than 11, as many columns of 44 px as fit, row after row. The classes are written out in
 * full for Tailwind to find them.
 */
export function scaleLayout(points: number): {
  className: string;
  style: Record<string, string>;
  stacks: boolean;
} {
  const row = `repeat(${points}, minmax(0, 1fr))`;
  if (points <= SCALE_ROW_POINTS)
    return { className: '', style: { gridTemplateColumns: row }, stacks: false };
  if (points <= 11)
    return {
      className:
        'grid-cols-1 @min-[18.375rem]:grid-cols-(--scale-two-rows) @min-[34rem]:grid-cols-(--scale-row)',
      style: {
        '--scale-row': row,
        '--scale-two-rows': `repeat(${Math.ceil(points / 2)}, minmax(0, 1fr))`,
      },
      stacks: true,
    };
  return {
    className: 'grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))]',
    style: {},
    stacks: false,
  };
}

/** Runs of scale points that lead to the same place: "0–6 → skips to D7 · 7–10 → next". */
function ScaleRoutes({ points, routes }: { points: number[]; routes: Record<string, RouteHint> }) {
  const runs: { from: number; to: number; hint: RouteHint }[] = [];
  for (const n of points) {
    const hint = routes[String(n)];
    if (!hint) continue;
    const last = runs.at(-1);
    if (last && last.hint.text === hint.text) last.to = n;
    else runs.push({ from: n, to: n, hint });
  }
  if (!runs.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2" data-testid="scale-routes">
      {runs.map((r) => (
        <li key={r.from} className="flex items-center gap-1 text-xs">
          <span className="font-mono">{r.from === r.to ? r.from : `${r.from}–${r.to}`}</span>
          <RouteTag hint={r.hint} />
        </li>
      ))}
    </ul>
  );
}

export function Grid(p: ControlProps) {
  const { t } = useTranslation(RENDERER_NS);
  const rows = p.question.rows ?? [];
  const value =
    typeof p.value === 'object' &&
    p.value !== null &&
    !Array.isArray(p.value) &&
    !isSpecial(p.value)
      ? (p.value as Record<string, string | number>)
      : {};
  const set = (row: string | number, code: string | number) =>
    p.onChange({ ...value, [String(row)]: code });
  const clearRow = (row: string | number) => {
    const { [String(row)]: _gone, ...rest } = value;
    p.onChange(Object.keys(rest).length ? rest : null);
  };
  return (
    <Fieldset heading={p.heading} describedBy={p.describedBy}>
      <div className="@container flex flex-col divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
        {rows.map((r) => (
          <fieldset
            key={String(r.code)}
            className="grid gap-2 p-3 @2xl:grid-cols-[minmax(8rem,1fr)_3fr] @2xl:items-center"
            data-row={String(r.code)}
          >
            <legend className="sr-only">{pick(r.label, p.lang, p.defaultLang)}</legend>
            <span aria-hidden="true" className="font-medium">
              {pick(r.label, p.lang, p.defaultLang)}
            </span>
            {/* Narrow (a phone, or the preview's phone frame: the grid's own width, not the
                screen's), each option takes its own line, as in a single choice, so a label is
                never broken letter by letter; wider, they share the row and wrap whole. */}
            <div className="flex flex-col gap-2 @md:flex-row @md:flex-wrap">
              {p.options.map((o) => (
                <label
                  key={String(o.code)}
                  className={`${optionBox(p.touch)} @md:flex-[1_1_auto] @md:justify-center`}
                >
                  <input
                    type="radio"
                    name={`${p.question.name}-${String(r.code)}`}
                    className="size-4 accent-indigo-600"
                    checked={String(value[String(r.code)]) === String(o.code)}
                    onChange={() => set(r.code, o.code)}
                    onClick={() => {
                      if (String(value[String(r.code)]) === String(o.code)) clearRow(r.code);
                    }}
                    data-code={String(o.code)}
                  />
                  <Code code={o.code} show={p.showCodes} />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      {p.showCodes ? <p className="mt-2 text-xs text-slate-600">{t('question.gridKeys')}</p> : null}
    </Fieldset>
  );
}

export function Ranking(p: ControlProps) {
  const { t } = useTranslation(RENDERER_NS);
  const listRef = useRef<HTMLOListElement>(null);
  const positions = useRef(new Map<string, number>());
  // The button pressed last: after the move it is focused again on the row's new place (or its
  // other arrow, at an end), so the keyboard user keeps their spot; the new rank is announced.
  const pressed = useRef<{ code: string; dir: 'up' | 'down' } | null>(null);
  const [announce, setAnnounce] = useRendererNote();
  const answered = Array.isArray(p.value) ? (p.value as (string | number)[]) : null;
  const order = answered
    ? answered
        .map((c) => p.options.find((o) => String(o.code) === String(c)))
        .filter((o): o is RenderedOption => !!o)
    : p.options;
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    const o = order[i];
    const other = order[j];
    if (!o || !other) return;
    const next = order.map((x) => x.code);
    next[i] = other.code;
    next[j] = o.code;
    pressed.current = { code: String(o.code), dir: d < 0 ? 'up' : 'down' };
    setAnnounce({ key: 'question.moved', vars: { label: o.label, n: j + 1, total: next.length } });
    p.onChange(next);
  };
  // FLIP: each row slides from where it was to its new place, so a change of rank is seen.
  const orderKey = order.map((o) => String(o.code)).join('|');
  useLayoutEffect(() => {
    const target = pressed.current;
    pressed.current = null;
    if (target) {
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-rank-code="${CSS.escape(target.code)}"]`,
      );
      const same = row?.querySelector<HTMLButtonElement>(`[data-move="${target.dir}"]`);
      const other = row?.querySelector<HTMLButtonElement>(
        `[data-move="${target.dir === 'up' ? 'down' : 'up'}"]`,
      );
      (same && !same.disabled ? same : other)?.focus();
    }
    const items = listRef.current?.querySelectorAll<HTMLElement>('[data-rank-code]') ?? [];
    const reduce = mediaQuery('(prefers-reduced-motion: reduce)')?.matches;
    items.forEach((el) => {
      // Always set: the rows were selected by it.
      const code = el.dataset.rankCode;
      if (code === undefined) return;
      const top = el.offsetTop;
      const before = positions.current.get(code);
      positions.current.set(code, top);
      if (reduce || before === undefined || before === top || !canAnimate(el)) return;
      el.animate(
        [
          { transform: `translateY(${before - top}px)`, backgroundColor: 'rgb(238 242 255)' },
          { transform: 'translateY(0)' },
        ],
        { duration: 260, easing: 'cubic-bezier(.2,.7,.3,1)' },
      );
    });
  }, [orderKey]);
  return (
    <Fieldset heading={p.heading} describedBy={p.describedBy}>
      <ol ref={listRef} className="relative flex flex-col gap-2">
        {order.map((o, i) => (
          <li
            key={String(o.code)}
            data-rank-code={String(o.code)}
            className="flex items-center gap-3 rounded-lg border border-slate-300 bg-white px-3 py-2"
          >
            <span className="w-16 text-sm text-slate-600">{t('question.rank', { n: i + 1 })}</span>
            <Code code={o.code} show={p.showCodes} />
            <span className="flex-1">{o.label}</span>
            <button
              type="button"
              className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40"
              aria-label={t('question.moveUp', { label: o.label })}
              data-move="up"
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40"
              aria-label={t('question.moveDown', { label: o.label })}
              data-move="down"
              disabled={i === order.length - 1}
              onClick={() => move(i, 1)}
            >
              ↓
            </button>
          </li>
        ))}
      </ol>
      {p.showCodes ? <p className="mt-2 text-xs text-slate-600">{t('question.rankKeys')}</p> : null}
      <p className="sr-only" aria-live="polite" data-testid="rank-announce">
        {announce}
      </p>
      {!answered ? (
        <button
          type="button"
          className="mt-3 rounded-md border border-indigo-600 px-3 py-1.5 text-indigo-ink-700"
          onClick={() => p.onChange(order.map((o) => o.code))}
        >
          {t('question.keepOrder')}
        </button>
      ) : null}
    </Fieldset>
  );
}
