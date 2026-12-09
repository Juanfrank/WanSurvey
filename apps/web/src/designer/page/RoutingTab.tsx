import { LogicCheck } from './LogicCheck.js';
import { useTranslation } from 'react-i18next';
import { Card } from '../../routes/ui.js';
import { RoutingMap } from '../RoutingMap.js';
import { type Draft } from '../tree.js';
import { type DraftApi } from '../useDraft.js';
import { type useRouting } from '../useRouting.js';

/** The logic check and the routing map. */
export function RoutingTab({
  d,
  draft,
  routing,
  lang,
  highlight,
  setHighlight,
  problemsById,
  onOpen,
}: {
  d: DraftApi;
  draft: Draft;
  routing: ReturnType<typeof useRouting>;
  lang: string;
  highlight: boolean;
  setHighlight: (on: boolean) => void;
  problemsById: Map<string, { errors: number; warnings: number }>;
  /** Goes to the item in the form tab. */
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <LogicCheck
        diagnostics={d.diagnostics}
        highlight={highlight}
        onHighlight={setHighlight}
        onGoTo={onOpen}
      />
      {routing ? (
        <RoutingMap
          draft={draft}
          routing={routing}
          lang={lang}
          problems={highlight ? problemsById : null}
          onOpen={onOpen}
        />
      ) : (
        <Card>{t('designer.routing.unavailable')}</Card>
      )}
    </>
  );
}
