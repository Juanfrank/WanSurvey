import { useTranslation } from 'react-i18next';
import { FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function RevealSetting({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-start gap-2 font-medium">
        <input
          type="checkbox"
          className="mt-0.5"
          aria-describedby="settings-reveal-help"
          checked={form.revealToInterviewers}
          onChange={(e) => setForm({ ...form, revealToInterviewers: e.target.checked })}
        />
        {t('cases.settings.reveal')}
      </label>
      <FoldedHelp id="settings-reveal-help" className="ml-6 max-w-prose">
        {t('cases.settings.revealHelp')}
      </FoldedHelp>
    </div>
  );
}
