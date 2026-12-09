import { useTranslation } from 'react-i18next';
import { FoldedHelp } from '../../ui/fields.js';
import { useSampleFields } from '../hooks.js';
import { type SettingsBlockProps } from './types.js';

export function FieldworkFieldsSettings({
  form,
  setForm,
  projectId,
}: SettingsBlockProps & { projectId: string }) {
  const { t } = useTranslation();
  const sampleFields = useSampleFields(projectId);
  // Personal sample fields, which a project may mark as needed to reach the household.
  const personalFields = Array.isArray(sampleFields.data)
    ? sampleFields.data.filter((f) => f.pii)
    : [];
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5" data-testid="fieldwork-fields">
      <legend className="mb-1 font-medium">{t('cases.settings.fieldworkTitle')}</legend>
      <FoldedHelp className="max-w-prose">{t('cases.settings.fieldworkHelp')}</FoldedHelp>
      {personalFields.map((f) => {
        const chosen = form.capi.fieldworkFields;
        return (
          <label key={f.name} className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={chosen.includes(f.name)}
              onChange={(e) =>
                setForm({
                  ...form,
                  capi: {
                    ...form.capi,
                    fieldworkFields: e.target.checked
                      ? [...chosen, f.name]
                      : chosen.filter((x) => x !== f.name),
                  },
                })
              }
            />
            <span>
              {f.label ?? f.name}
              {f.label ? (
                <span className="ml-1 font-mono text-xs text-slate-500">{f.name}</span>
              ) : null}
            </span>
          </label>
        );
      })}
      {Array.isArray(sampleFields.data) && !personalFields.length ? (
        <p className="text-slate-600">{t('cases.settings.fieldworkNone')}</p>
      ) : null}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={!!form.capi.fieldworkAddress}
          onChange={(e) =>
            setForm({
              ...form,
              capi: { ...form.capi, fieldworkAddress: e.target.checked },
            })
          }
        />
        {t('cases.settings.fieldworkAddress')}
      </label>
    </fieldset>
  );
}
