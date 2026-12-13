import { useTranslation } from 'react-i18next';
import { Card } from '../routes/ui.js';

/** Steps of a part of the guide, in order: `device.guide.<part>.<n>`, 1 to `count`. */
const STEPS = { install: 6, permissions: 2, care: 4, updates: 2 } as const;

/**
 * How to install WanSurvey on an Android tablet with Chrome and look after what it keeps, at the
 * foot of My device, folded: the interviewer opens it when setting up a tablet or in doubt.
 */
export function DeviceGuide() {
  const { t } = useTranslation();
  const part = (name: keyof typeof STEPS, ordered: boolean) => {
    const items = Array.from({ length: STEPS[name] }, (_, i) => (
      <li key={i}>{t(`device.guide.${name}.${i + 1}`)}</li>
    ));
    return (
      <section aria-labelledby={`guide-${name}`} className="flex flex-col gap-1">
        <h3 id={`guide-${name}`} className="font-semibold">
          {t(`device.guide.${name}.title`)}
        </h3>
        {ordered ? (
          <ol className="list-decimal space-y-1 pl-5">{items}</ol>
        ) : (
          <ul className="list-disc space-y-1 pl-5">{items}</ul>
        )}
      </section>
    );
  };
  return (
    <Card>
      <details data-testid="device-guide" className="group text-sm">
        <summary className="cursor-pointer text-lg font-semibold">
          {t('device.guide.title')}
        </summary>
        <div className="mt-3 flex flex-col gap-4">
          <p>{t('device.guide.intro')}</p>
          {part('install', true)}
          {part('permissions', false)}
          {part('care', false)}
          {part('updates', false)}
          <p className="text-slate-600">{t('device.guide.other')}</p>
        </div>
      </details>
    </Card>
  );
}
