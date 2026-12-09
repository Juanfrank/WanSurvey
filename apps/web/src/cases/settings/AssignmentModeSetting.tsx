import type { AssignmentMode } from '@wansurvey/schema';
import { useTranslation } from 'react-i18next';
import { FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function AssignmentModeSetting({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  const modes: AssignmentMode[] = ['assigned', 'pool'];
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5" aria-describedby="settings-mode-help">
      <legend className="mb-1 font-medium">{t('cases.settings.mode')}</legend>
      {modes.map((m) => (
        <label key={m} className="flex items-start gap-2">
          <input
            type="radio"
            name="assignment-mode"
            className="mt-0.5"
            value={m}
            checked={form.assignmentMode === m}
            onChange={() => setForm({ ...form, assignmentMode: m })}
          />
          {t(`cases.settings.${m}`)}
        </label>
      ))}
      <FoldedHelp id="settings-mode-help" className="ml-6 max-w-prose">
        {t('cases.settings.poolHelp')}
      </FoldedHelp>
    </fieldset>
  );
}
