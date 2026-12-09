import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp, smallBtn } from '../../ui/fields.js';
import { InfoTip } from '../samplingControls.js';
import { RetentionPreview } from './RetentionPreview.js';
import { type SettingsBlockProps } from './types.js';

/** Retention periods offered with one click (days). */
const RETENTION_CHOICES = [90, 180, 365] as const;

export function RetentionSettings({
  form,
  setForm,
  projectId,
}: SettingsBlockProps & { projectId: string }) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="retention-settings">
      <legend className="mb-1 font-medium">{t('cases.privacy.retentionTitle')}</legend>
      <label className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          max={3650}
          className={`${controlCls} w-28`}
          value={form.retention.anonymiseAfterDays ?? ''}
          onChange={(e) =>
            setForm({
              ...form,
              retention: {
                anonymiseAfterDays:
                  e.target.value === '' ? null : Math.max(1, Number(e.target.value)),
              },
            })
          }
        />
        {t('cases.privacy.retentionDays')}
      </label>
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('cases.privacy.retentionSuggested')}
      >
        <span className="whitespace-nowrap text-slate-600">
          {t('cases.privacy.retentionSuggested')}
        </span>
        {/* The choices wrap together, never one alone on a line of its own. */}
        <span className="flex flex-nowrap gap-2">
          {RETENTION_CHOICES.map((d) => (
            <button
              key={d}
              type="button"
              className={`${smallBtn} whitespace-nowrap`}
              aria-pressed={form.retention.anonymiseAfterDays === d}
              onClick={() => setForm({ ...form, retention: { anonymiseAfterDays: d } })}
            >
              {t('cases.privacy.retentionChoice', { count: d })}
            </button>
          ))}
        </span>
      </div>
      <FoldedHelp className="max-w-prose">{t('cases.privacy.retentionHelp')}</FoldedHelp>
      {form.retention.anonymiseAfterDays === null ? (
        <p role="alert" className="flex max-w-prose items-center font-medium text-amber-ink-900">
          {t('cases.privacy.retentionNoneShort')}
          <InfoTip
            id="retention-none"
            term={t('cases.privacy.retentionNoneShort')}
            text={t('cases.privacy.retentionNone')}
            align="start"
          />
        </p>
      ) : (
        <RetentionPreview projectId={projectId} days={form.retention.anonymiseAfterDays} />
      )}
    </fieldset>
  );
}
