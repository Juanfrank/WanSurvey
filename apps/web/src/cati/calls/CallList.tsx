import { useTranslation } from 'react-i18next';
import { locale } from '../../format.js';
import type { CallRow } from './types.js';

/** Past calls of a case (the case drawer and the calls workspace). */
export function CallList({ rows }: { rows: CallRow[] }) {
  const { t, i18n } = useTranslation();
  if (!rows.length) return <p className="text-slate-600">{t('cati.noHistory')}</p>;
  return (
    <ul className="flex flex-col gap-1" data-testid="call-history">
      {rows.map((r) => (
        <li key={r.id}>
          {t('cati.historyRow', {
            when: new Date(r.startedAt).toLocaleString(locale(i18n.language), {
              dateStyle: 'short',
              timeStyle: 'short',
            }),
            outcome: r.outcome ? t(`cati.outcomes.${r.outcome}`) : '—',
            who: r.interviewer ?? '—',
          })}
          {r.numberMasked ? (
            <>
              {' · '}
              <span className="font-mono text-slate-600">{r.numberMasked}</span>
            </>
          ) : null}
          {r.note ? <span className="block text-slate-600">“{r.note}”</span> : null}
        </li>
      ))}
    </ul>
  );
}
