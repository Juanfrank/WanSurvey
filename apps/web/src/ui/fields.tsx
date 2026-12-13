import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

/** Input look without a width, for inline controls. */
export const controlCls =
  'min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-red-600';
export const inputCls = `w-full ${controlCls}`;
/** The roomy input look of the sign-in and admin forms (indigo focus, more padding). */
export const roomyInputCls =
  'w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 focus:border-indigo-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/**
 * The two looks of a field: `compact` (the designer and settings forms) and `roomy` (sign-in
 * and admin forms).
 */
export type FieldSize = 'compact' | 'roomy';
const inputClsBySize: Record<FieldSize, string> = { compact: inputCls, roomy: roomyInputCls };
/** A compact secondary button: the same family as `Button` (border, weight, disabled look). */
export const smallBtn =
  'rounded-md border border-slate-300 bg-white px-3 py-1 text-sm font-semibold text-navy hover:border-indigo-600 hover:text-indigo-ink-600 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-slate-300 disabled:hover:text-navy';

export function Group({
  title,
  tip,
  children,
  className = '',
}: {
  title: ReactNode;
  /** An (i) after the title, with what the group is for; kept out of the group's name. */
  tip?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <fieldset
      className={`flex min-w-0 flex-col gap-3 ${className}`}
      aria-labelledby={tip ? titleId : undefined}
    >
      <legend className="mb-1 text-sm font-semibold text-slate-800">
        {tip ? (
          <span className="inline-flex items-center">
            <span id={titleId}>{title}</span>
            {tip}
          </span>
        ) : (
          title
        )}
      </legend>
      {children}
    </fieldset>
  );
}

function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="text-sm font-medium text-slate-700">
      {children}
    </label>
  );
}

/**
 * Inside it, a long `Hint` (a plain text over `LONG_HINT` characters) shows as one line behind
 * an (i) that unfolds it (`FoldedHelp`); short hints stay as they are. The designer's editor
 * sets it, so its fields are not followed by paragraphs of grey text.
 */
export const FoldHintsContext = createContext(false);
const LONG_HINT = 90;

export function Hint({ id, children }: { id?: string; children: ReactNode }) {
  const fold = useContext(FoldHintsContext);
  if (fold && typeof children === 'string' && children.length > LONG_HINT)
    return <FoldedHelp id={id}>{children}</FoldedHelp>;
  return (
    <p id={id} className="text-xs text-slate-600">
      {children}
    </p>
  );
}

/**
 * A long explanation kept to its first line, with an (i) in front: a click (or Enter on it)
 * unfolds the whole text, another folds it. For screen readers it is a "Help" button followed
 * by the text, and the text (with `id`) stays a field's `aria-describedby` even while folded. A
 * disclosure (`details`), so it also opens inside a disabled fieldset (read-only viewers).
 */
export function FoldedHelp({
  id,
  children,
  className = '',
}: {
  /** Put on the text, for `aria-describedby`. */
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  // Closed, two lines; when that cuts the text, a visible "more" says the rest opens.
  const textRef = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children]);
  return (
    <details className={`group text-xs text-slate-600 ${className}`} data-folded-help="">
      <summary className="flex cursor-pointer list-none items-start gap-1.5 rounded hover:text-slate-800 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="mt-px inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-slate-500 font-serif text-[10px] font-bold italic leading-none text-slate-700"
        >
          i
        </span>
        {/* What the eye reads: one line, all of it once open. */}
        <span className="flex min-w-0 flex-col items-start">
          <span
            ref={textRef}
            aria-hidden="true"
            className="line-clamp-2 min-w-0 group-open:line-clamp-none"
          >
            {children}
          </span>
          {cut ? (
            <span
              aria-hidden="true"
              className="font-medium text-indigo-ink-700 underline group-open:hidden"
            >
              {t('designer.moreHelpShort')}
            </span>
          ) : null}
        </span>
        <span className="sr-only">{t('designer.moreHelp')}</span>
      </summary>
      {/* What screen readers read: the description of a field, and after the button once open. */}
      <span id={id} className="sr-only">
        {children}
      </span>
    </details>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="text-xs text-red-ink-800">
      {children}
    </p>
  );
}

/**
 * A label and a plain input: the form field of the sign-in and admin screens. Other input
 * attributes go to the input (and win over the look). Without hint or error handling; use
 * `TextField` for those.
 */
export function Field({
  label,
  id,
  size = 'roomy',
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  label: string;
  id: string;
  size?: FieldSize;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <input id={id} className={inputClsBySize[size]} {...rest} />
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  onCommit,
  mono,
  placeholder,
  hint,
  error,
  multiline,
  id: givenId,
  inputMode,
  size = 'compact',
}: {
  size?: FieldSize;
  label: ReactNode;
  value: string | undefined;
  onChange?(v: string): void;
  /** Called on blur/Enter instead of on every key (for renames). */
  onCommit?(v: string): void;
  mono?: boolean;
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  multiline?: boolean;
  id?: string;
  inputMode?: 'numeric' | 'decimal' | 'text';
}) {
  const auto = useId();
  const id = givenId ?? auto;
  const [local, setLocal] = useState(value ?? '');
  useEffect(() => setLocal(value ?? ''), [value]);
  const described = [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ');
  const props = {
    id,
    className: `${inputClsBySize[size]} ${mono ? 'font-mono' : ''}`,
    value: onCommit ? local : (value ?? ''),
    placeholder,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': described || undefined,
    onChange: (e: { target: { value: string } }) =>
      onCommit ? setLocal(e.target.value) : onChange?.(e.target.value),
    onBlur: () => {
      if (onCommit && local !== (value ?? '')) onCommit(local);
    },
  };
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <textarea rows={3} {...props} />
      ) : (
        <input
          type="text"
          inputMode={inputMode}
          {...props}
          onKeyDown={(e) => {
            if (onCommit && e.key === 'Enter') {
              e.preventDefault();
              if (local !== (value ?? '')) onCommit(local);
            }
          }}
        />
      )}
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </div>
  );
}

/** A number input that allows clearing (undefined) and keeps partial typing like "-" or "1.". */
export function NumberField({
  label,
  value,
  onChange,
  integer,
  hint,
  error,
  size = 'compact',
}: {
  size?: FieldSize;
  label: ReactNode;
  value: number | undefined;
  onChange(v: number | undefined): void;
  integer?: boolean;
  hint?: ReactNode;
  error?: string;
}) {
  const id = useId();
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    if (value !== Number(text) || text === '') setText(value === undefined ? '' : String(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the parent's value, not the text being typed
  }, [value]);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <input
        id={id}
        type="text"
        inputMode={integer ? 'numeric' : 'decimal'}
        className={inputClsBySize[size]}
        value={text}
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [hint ? `${id}-hint` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') ||
          undefined
        }
        onChange={(e) => {
          const v = e.target.value.trim();
          setText(e.target.value);
          if (v === '') onChange(undefined);
          else if (/^-?\d+(\.\d+)?$/.test(v)) {
            const n = Number(v);
            onChange(integer ? Math.trunc(n) : n);
          }
        }}
      />
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </div>
  );
}

export function CheckField({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: ReactNode;
  checked: boolean;
  onChange(v: boolean): void;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <label
        className={`flex items-center gap-2 text-sm ${disabled ? 'text-slate-500' : ''}`}
        htmlFor={id}
      >
        <input
          id={id}
          type="checkbox"
          className="h-4 w-4"
          checked={checked}
          disabled={disabled}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        {label}
      </label>
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
  id: givenId,
  size = 'compact',
}: {
  size?: FieldSize;
  label: ReactNode;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange(v: T): void;
  hint?: ReactNode;
  id?: string;
}) {
  const auto = useId();
  const id = givenId ?? auto;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className={inputClsBySize[size]}
        value={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  );
}

/** Drops undefined/empty fields so the saved JSON stays clean. */
export function clean<T extends object>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0 && k !== 'items' && k !== 'options') continue;
    out[k] = v;
  }
  return out as T;
}
