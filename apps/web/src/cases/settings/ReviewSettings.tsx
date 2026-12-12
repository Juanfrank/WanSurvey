import { useTranslation } from 'react-i18next';
import { controlCls } from '../../ui/fields.js';
import { type SettingsBlockProps } from './types.js';

export function ReviewSettings({ form, setForm }: SettingsBlockProps) {
  const { t } = useTranslation();
  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="review-settings">
      <legend className="mb-1 font-medium">{t('review.settings.title')}</legend>
      {(
        [
          ['sample', 'samplePercent', 1, 0, 100],
          ['sampleMin', 'sampleMinPerInterviewer', 1, 0, 100],
          ['speeding', 'speedingMsPerQuestion', 1000, 0, 600],
          ['speedingMedian', 'speedingMedianPercent', 1, 0, 100],
          ['straight', 'straightlineMinItems', 1, 2, 100],
        ] as const
      ).map(([label, key, scale, min, max]) => (
        <label key={key} className="flex items-center gap-2">
          <input
            type="number"
            min={min}
            max={max}
            step={scale === 1000 ? 0.1 : 1}
            className={`${controlCls} w-24`}
            value={form.review[key] / scale}
            onChange={(e) =>
              setForm({
                ...form,
                review: {
                  ...form.review,
                  [key]: Math.round(Number(e.target.value) * scale),
                },
              })
            }
          />
          {t(`review.settings.${label}`)}
        </label>
      ))}
      {(
        [
          ['shortPageShare', 'shortPageShare', 100, 5, 100],
          ['clusterMetres', 'clusterMetres', 1, 5, 5000],
          ['clusterMin', 'clusterMinInterviews', 1, 2, 100],
          ['nearDuplicate', 'nearDuplicatePercent', 1, 50, 100],
        ] as const
      ).map(([label, key, scale, min, max]) => (
        <label key={key} className="flex items-center gap-2">
          <input
            type="number"
            min={min}
            max={max}
            className={`${controlCls} w-24`}
            value={Math.round(form.review.risk[key] * scale)}
            onChange={(e) =>
              setForm({
                ...form,
                review: {
                  ...form.review,
                  risk: { ...form.review.risk, [key]: Number(e.target.value) / scale },
                },
              })
            }
          />
          {t(`review.settings.${label}`)}
        </label>
      ))}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.review.rejectReopensCase}
          onChange={(e) =>
            setForm({
              ...form,
              review: { ...form.review, rejectReopensCase: e.target.checked },
            })
          }
        />
        {t('review.settings.rejectReopens')}
      </label>
    </fieldset>
  );
}
