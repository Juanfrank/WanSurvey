import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function CapiSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="capi-settings">
      <legend className="mb-1 font-medium">{t('cases.settings.capiTitle')}</legend>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.capi.gps === 'start_end'}
          onChange={(e) =>
            setForm({
              ...form,
              capi: { ...form.capi, gps: e.target.checked ? 'start_end' : 'off' },
            })
          }
        />
        {t('cases.settings.gps')}
      </label>
      <label className="flex flex-col gap-1">
        <span>{t('cases.settings.gpsNotice')}</span>
        <textarea
          className={`${controlCls} min-h-[3rem]`}
          value={form.capi.gpsNotice}
          maxLength={1000}
          onChange={(e) => setForm({ ...form, capi: { ...form.capi, gpsNotice: e.target.value } })}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span>{t('cases.settings.maxVisits')}</span>
        <input
          type="number"
          min={1}
          max={20}
          className={`${controlCls} w-24`}
          aria-describedby="settings-visits-help"
          value={form.capi.maxVisits}
          onChange={(e) =>
            setForm({ ...form, capi: { ...form.capi, maxVisits: Number(e.target.value) } })
          }
        />
      </label>
      <FoldedHelp id="settings-visits-help" className="max-w-prose">
        {t('cases.settings.maxVisitsHelp')}
      </FoldedHelp>
    </fieldset>
  );
}
