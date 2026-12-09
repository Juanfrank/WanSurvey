import { useTranslation } from 'react-i18next';
import { FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function ApprovalSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="approval-settings">
      <legend className="mb-1 font-medium">{t('cases.settings.approvalTitle')}</legend>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.publishApproval.required}
          onChange={(e) => setForm({ ...form, publishApproval: { required: e.target.checked } })}
        />
        {t('cases.settings.approvalRequired')}
      </label>
      <FoldedHelp className="max-w-prose">{t('cases.settings.approvalHelp')}</FoldedHelp>
    </fieldset>
  );
}
