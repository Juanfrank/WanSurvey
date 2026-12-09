import { useTranslation } from 'react-i18next';
import { initials } from '../Outline.js';
import { type useCollab } from '../useCollab.js';

/** Who else is editing the questionnaire, and the last notice. */
export function PresenceBar({
  editors,
  notice,
}: {
  editors: ReturnType<typeof useCollab>;
  notice: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-sm text-slate-700"
      data-testid="presence"
    >
      {editors.length ? (
        <>
          <span>{t('designer.collab.others')}</span>
          {editors.map((e) => (
            <span
              key={e.userId}
              className="flex items-center gap-1 rounded-full bg-sky-50 py-0.5 pl-0.5 pr-2"
            >
              <span
                aria-hidden
                className="rounded-full bg-sky-800 px-1.5 text-[10px] font-semibold text-on-fill"
              >
                {initials(e.name)}
              </span>
              {e.name}
              {e.itemId ? (
                <span className="text-xs text-slate-600">
                  {t('designer.collab.on', { id: e.itemId })}
                </span>
              ) : null}
            </span>
          ))}
        </>
      ) : null}
      {notice ? <span className="text-xs text-slate-600">{notice}</span> : null}
    </div>
  );
}
