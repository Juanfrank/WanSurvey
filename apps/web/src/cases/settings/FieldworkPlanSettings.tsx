import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function FieldworkPlanSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="fieldwork-settings">
      <legend className="mb-1 font-medium">{t('analysis.settings.title')}</legend>
      {/* The label above its box, like the dates: a long label beside a narrow box
                        broke into a column of words in a narrow layout (the setup wizard). */}
      <label className="flex flex-col gap-1">
        {t('analysis.settings.target')}
        <input
          type="number"
          min={0}
          className={`${controlCls} w-28`}
          value={form.fieldwork.targetCompletes ?? ''}
          onChange={(e) =>
            setForm({
              ...form,
              fieldwork: {
                ...form.fieldwork,
                targetCompletes: e.target.value === '' ? null : Math.max(0, Number(e.target.value)),
              },
            })
          }
        />
      </label>
      <div className="flex flex-wrap gap-4">
        {(['startsOn', 'endsOn'] as const).map((k) => (
          <label key={k} className="flex flex-col gap-1">
            {t(`analysis.settings.${k}`)}
            <input
              type="date"
              className={`${controlCls} w-auto max-w-full`}
              value={form.fieldwork[k] ?? ''}
              data-jump={k === 'startsOn' ? 'dates' : undefined}
              {...(k === 'endsOn' && form.fieldwork.startsOn
                ? { min: form.fieldwork.startsOn }
                : {})}
              onChange={(e) =>
                setForm({
                  ...form,
                  fieldwork: { ...form.fieldwork, [k]: e.target.value || null },
                })
              }
            />
          </label>
        ))}
      </div>
      <FoldedHelp className="max-w-prose">{t('analysis.settings.planHelp')}</FoldedHelp>
    </fieldset>
  );
}
