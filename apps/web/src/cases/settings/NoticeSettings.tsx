import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function NoticeSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="notice-settings">
      <legend className="mb-1 font-medium">{t('cases.privacy.noticeTitle')}</legend>
      <FoldedHelp className="max-w-prose">{t('cases.privacy.noticeHelp')}</FoldedHelp>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.notice.required}
          onChange={(e) =>
            setForm({ ...form, notice: { ...form.notice, required: e.target.checked } })
          }
        />
        {t('cases.privacy.noticeRequired')}
      </label>
      {/* The box beside its words (they wrap next to it), then the age. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5 flex-none"
            checked={form.notice.minAge !== null}
            onChange={(e) =>
              setForm({
                ...form,
                notice: { ...form.notice, minAge: e.target.checked ? 18 : null },
              })
            }
          />
          <span>{t('cases.privacy.minAge')}</span>
        </label>
        {form.notice.minAge !== null ? (
          <input
            type="number"
            min={5}
            max={30}
            aria-label={t('cases.privacy.minAgeValue')}
            className={`${controlCls} w-20`}
            value={form.notice.minAge}
            onChange={(e) =>
              setForm({
                ...form,
                notice: {
                  ...form.notice,
                  minAge: Math.min(30, Math.max(5, Number(e.target.value) || 18)),
                },
              })
            }
          />
        ) : null}
      </div>
      <FoldedHelp className="max-w-prose">{t('cases.privacy.minAgeHelp')}</FoldedHelp>
    </fieldset>
  );
}
