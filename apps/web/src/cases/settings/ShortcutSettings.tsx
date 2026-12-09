import { useTranslation } from 'react-i18next';
import { FUNCTION_KEYS } from '@wansurvey/schema';
import { controlCls } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function ShortcutSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="shortcut-settings">
      <legend className="mb-1 font-medium">{t('interview.shortcutSettings.title')}</legend>
      <div className="flex flex-wrap gap-4">
        {(['dontKnow', 'refused'] as const).map((k) => (
          <label key={k} className="flex flex-col gap-1">
            {t(`interview.shortcutSettings.${k}`)}
            <select
              className={controlCls}
              value={form.shortcuts[k]}
              onChange={(e) =>
                setForm({
                  ...form,
                  shortcuts: {
                    ...form.shortcuts,
                    [k]: e.target.value as typeof form.shortcuts.dontKnow,
                  },
                })
              }
            >
              {FUNCTION_KEYS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        ))}
        {(['note', 'navigator', 'pause'] as const).map((k) => (
          <label key={k} className="flex flex-col gap-1">
            {t(`interview.shortcutSettings.${k}`)}
            <span className="flex items-center gap-1">
              Ctrl +
              <input
                className={`${controlCls} w-14 uppercase`}
                maxLength={1}
                pattern="[A-Za-z]"
                required
                value={form.shortcuts[k]}
                onChange={(e) =>
                  setForm({
                    ...form,
                    shortcuts: { ...form.shortcuts, [k]: e.target.value.toLowerCase() },
                  })
                }
              />
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
