import { compile, type CompiledQuestionnaire } from '@wansurvey/logic';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ScenariosPanel } from '../../preview/panels.js';
import { Card } from '../../routes/ui.js';
import { useApiScenarios } from '../hooks.js';
import { type DraftApi } from '../useDraft.js';

function compiledOf(q: DraftApi['questionnaire']): CompiledQuestionnaire | null {
  if (!q) return null;
  try {
    return compile(q);
  } catch {
    return null;
  }
}

export function ScenariosTab({
  d,
  projectId,
  qid,
}: {
  d: DraftApi;
  projectId: string;
  qid: string;
}) {
  const { t } = useTranslation();
  const scenarios = useApiScenarios(projectId, qid);
  const compiled = useMemo(() => compiledOf(d.questionnaire), [d.questionnaire]);
  return (
    <Card>
      {compiled ? (
        <ScenariosPanel store={scenarios} compiled={compiled} help={t('designer.scenariosHelp')} />
      ) : (
        <p className="text-sm">{t('designer.preview.fixFirst')}</p>
      )}
    </Card>
  );
}
