import { useTranslation } from 'react-i18next';
import { PhoneIcon } from '../../routes/icons.js';
import { phoneKind } from '../calls-logic.js';
import type { Served } from './types.js';

/** The case's numbers: pick the one to call (Alt+1–3), or dial it straight away. */
export function PhonePicker({
  phones,
  phone,
  setPhone,
}: {
  phones: Served['phones'];
  phone: number;
  setPhone: (i: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="mb-1 text-sm font-medium">{t('cati.phones')}</legend>
      {phones.map((p, i) => {
        const kind = phoneKind(p.label);
        return (
          // On a phone the number fills the line: the number and its kind one under the
          // other, never cut inside a word, and Call as an icon beside them.
          <div
            key={p.id}
            className="flex max-w-full min-w-0 items-stretch gap-1.5 max-sm:w-full"
            data-testid="phone"
          >
            <label className="flex min-w-0 items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50 max-sm:flex-1 pointer-coarse:min-h-11">
              <input
                type="radio"
                name="phone"
                checked={phone === i}
                onChange={() => setPhone(i)}
                aria-keyshortcuts={i < 3 ? `Alt+${i + 1}` : undefined}
              />
              <span className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                <span className="font-mono whitespace-nowrap">{p.masked}</span>
                {p.label ? (
                  <span className="truncate text-slate-600" title={p.label}>
                    {kind ? t(`cati.phoneKind.${kind}`) : p.label}
                  </span>
                ) : null}
              </span>
              {i < 3 ? (
                <kbd className="whitespace-nowrap text-xs text-slate-600 max-sm:ml-auto [@media(hover:none)]:hidden pointer-coarse:hidden">
                  {t('cati.phoneKey', { n: i + 1 })}
                </kbd>
              ) : null}
            </label>
            <a
              href={p.dial}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 text-sm font-semibold text-on-fill hover:bg-indigo-500"
              aria-label={t('cati.dial', { number: p.masked })}
            >
              <PhoneIcon className="h-4 w-4" />
              <span className="max-sm:hidden">{t('cati.dialShort')}</span>
            </a>
          </div>
        );
      })}
    </fieldset>
  );
}
