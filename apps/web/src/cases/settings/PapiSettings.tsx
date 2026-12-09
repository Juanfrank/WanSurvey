import { useTranslation } from 'react-i18next';
import { type SettingsBlockProps } from './types.js';

export function PapiSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="papi-settings">
      <legend className="mb-1 font-medium">{t('papi.settings.title')}</legend>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.papi.doubleEntry}
          onChange={(e) =>
            setForm({ ...form, papi: { ...form.papi, doubleEntry: e.target.checked } })
          }
        />
        {t('papi.settings.doubleEntry')}
      </label>
    </fieldset>
  );
}
