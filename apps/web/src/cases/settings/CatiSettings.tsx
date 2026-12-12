import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function CatiSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" data-testid="cati-settings">
      <legend className="mb-1 font-medium">{t('cati.settings.title')}</legend>
      <div className="flex flex-wrap gap-4">
        {(['from', 'to'] as const).map((k) => (
          <label key={k} className="flex flex-col gap-1">
            <span>{k === 'from' ? t('cati.settings.hoursFrom') : t('cati.settings.hoursTo')}</span>
            <input
              type="time"
              className={`${controlCls} w-auto max-w-full`}
              aria-describedby="settings-hours-help"
              value={form.cati.callingHours[k]}
              onChange={(e) =>
                setForm({
                  ...form,
                  cati: {
                    ...form.cati,
                    callingHours: { ...form.cati.callingHours, [k]: e.target.value },
                  },
                })
              }
            />
          </label>
        ))}
        <label className="flex flex-col gap-1">
          <span>{t('cati.settings.maxAttempts')}</span>
          <input
            type="number"
            min={1}
            max={50}
            className={`${controlCls} w-24`}
            value={form.cati.maxAttempts}
            onChange={(e) =>
              setForm({
                ...form,
                cati: { ...form.cati, maxAttempts: Number(e.target.value) },
              })
            }
          />
        </label>
        <label className="flex flex-col gap-1">
          <span>{t('cati.settings.minCallWindows')}</span>
          <input
            type="number"
            min={0}
            max={form.cati.callWindows.length}
            className={`${controlCls} w-24`}
            aria-describedby="settings-windows-help"
            value={form.cati.minCallWindows}
            onChange={(e) =>
              setForm({
                ...form,
                cati: { ...form.cati, minCallWindows: Number(e.target.value) },
              })
            }
          />
        </label>
      </div>
      <FoldedHelp id="settings-windows-help" className="max-w-prose">
        {t('cati.settings.minCallWindowsHelp')}
      </FoldedHelp>
      <FoldedHelp id="settings-hours-help" className="max-w-prose">
        {t('cati.settings.hoursHelp')}
      </FoldedHelp>
      <fieldset className="flex min-w-0 flex-wrap gap-4">
        <legend className="mb-1">{t('cati.settings.retry')}</legend>
        {(['no_answer', 'busy', 'voicemail'] as const).map((k) => (
          <label key={k} className="flex flex-col gap-1">
            <span>{t(`cati.settings.${k}`)}</span>
            <input
              type="number"
              min={1}
              max={10080}
              className={`${controlCls} w-24`}
              value={form.cati.retryMinutes[k]}
              onChange={(e) =>
                setForm({
                  ...form,
                  cati: {
                    ...form.cati,
                    retryMinutes: {
                      ...form.cati.retryMinutes,
                      [k]: Number(e.target.value),
                    },
                  },
                })
              }
            />
          </label>
        ))}
      </fieldset>
    </fieldset>
  );
}
