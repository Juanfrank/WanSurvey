import { useTranslation } from 'react-i18next';
import { LAWFUL_BASES, type LawfulBasis, type Mode } from '@wansurvey/schema';
import { BasisGuide, BasisMeaning } from '../../cawi/LawfulBasis.js';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

/** The channel each mode contacts people by; paper contacts nobody. */
const CHANNELS = [
  ['CATI', 'phone'],
  ['CAPI', 'visit'],
] as const;

export function BasisSettings({
  form,
  setForm,
  modes,
}: SettingsBlockProps & {
  /**
   * The project's modes: only their channels are asked for, so a project that does not call is
   * not told its interviewers cannot start for want of a basis for calls.
   */
  modes: readonly Mode[];
}) {
  const { t } = useTranslation();
  const channels = CHANNELS.filter(([m]) => modes.includes(m)).map(([, ch]) => ch);
  const web = modes.includes('CAWI');
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="basis-settings">
      <legend className="mb-1 font-medium">{t('cases.privacy.basisTitle')}</legend>
      {!channels.length && !web ? (
        // Paper only: nobody is called, visited or invited by the system.
        <p className="max-w-prose text-slate-600" data-testid="basis-not-needed">
          {t('cases.privacy.basisNotNeeded')}
        </p>
      ) : (
        <>
          <FoldedHelp className="max-w-prose">{t('cases.privacy.basisHelp')}</FoldedHelp>
          <BasisGuide />
        </>
      )}
      {channels.map((ch) => (
        <div key={ch} className="flex flex-col gap-1">
          <label className="flex flex-wrap items-center gap-2">
            <span className="w-48">
              {t(`cases.privacy.basis${ch === 'phone' ? 'Phone' : 'Visit'}`)}
            </span>
            <select
              className={`${controlCls} w-auto max-w-full`}
              aria-describedby={`basis-meaning-${ch}`}
              data-jump={`basis-${ch}`}
              value={form.contactBasis[ch] ?? ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  contactBasis: {
                    ...form.contactBasis,
                    [ch]: (e.target.value || null) as LawfulBasis | null,
                  },
                })
              }
            >
              <option value="">
                {t(ch === 'phone' ? 'cases.privacy.basisNone' : 'cases.privacy.basisNoneVisit')}
              </option>
              {LAWFUL_BASES.map((b) => (
                <option key={b} value={b}>
                  {t(`cawi.settings.bases.${b}`)}
                </option>
              ))}
            </select>
            {form.contactBasis[ch] === null ? (
              <span role="alert" className="text-sm font-medium text-amber-ink-900">
                {t('cases.privacy.basisMissing')}
              </span>
            ) : null}
          </label>
          <BasisMeaning basis={form.contactBasis[ch]} id={`basis-meaning-${ch}`} />
        </div>
      ))}
      {web ? (
        // The same value as the web settings' (settings.cawi.lawfulBasis): e-mail and SMS.
        <div className="flex flex-col gap-1">
          <label className="flex flex-wrap items-center gap-2">
            <span className="w-48">{t('cases.privacy.basisWeb')}</span>
            <select
              className={`${controlCls} w-auto max-w-full`}
              aria-describedby="basis-meaning-web"
              data-jump="basis-web"
              value={form.cawi.lawfulBasis ?? ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  cawi: {
                    ...form.cawi,
                    lawfulBasis: (e.target.value || null) as LawfulBasis | null,
                  },
                })
              }
            >
              <option value="">{t('cases.privacy.basisNoneWeb')}</option>
              {LAWFUL_BASES.map((b) => (
                <option key={b} value={b}>
                  {t(`cawi.settings.bases.${b}`)}
                </option>
              ))}
            </select>
            {form.cawi.lawfulBasis === null ? (
              <span role="alert" className="text-sm font-medium text-amber-ink-900">
                {t('cases.privacy.basisMissingWeb')}
              </span>
            ) : null}
          </label>
          <BasisMeaning basis={form.cawi.lawfulBasis} id="basis-meaning-web" />
        </div>
      ) : null}
    </fieldset>
  );
}
