import { type Mode, must } from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DiagnosticsPanel } from '../../preview/panels.js';
import { PreviewWorkbench } from '../../preview/PreviewPage.js';
import { usePreview } from '../../preview/usePreview.js';
import { Card } from '../../routes/ui.js';
import { smallBtn } from '../../ui/fields.js';
import { useApiScenarios } from '../hooks.js';
import { type Draft } from '../tree.js';
import { type DraftApi } from '../useDraft.js';

/** The slice 3 test mode on the current draft; it restarts only when asked, not on every edit. */
export function DraftPreview({
  d,
  projectId,
  qid,
  mode,
}: {
  d: DraftApi;
  projectId: string;
  qid: string;
  /** The mode to start the test in (`?mode=`, from the project setup's test step). */
  mode?: Mode;
}) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<Draft>(() => must(d.draft, 'a loaded draft to test'));
  const p = usePreview({ kind: 'draft', questionnaire: snapshot, name: d.name }, mode);
  const scenarios = useApiScenarios(projectId, qid);
  const changed = snapshot !== d.draft;
  return (
    <div className="flex flex-col gap-4">
      {changed ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900">
          {t('designer.preview.changed')}
          <button
            type="button"
            className={smallBtn}
            onClick={() => {
              const current = must(d.draft, 'a loaded draft to test');
              setSnapshot(current);
              p.setSource({ kind: 'draft', questionnaire: current, name: d.name });
            }}
          >
            {t('designer.preview.reload')}
          </button>
        </div>
      ) : null}
      {!p.loaded.compiled ? (
        <Card>
          <p className="mb-2 text-sm">{t('designer.preview.fixFirst')}</p>
          <DiagnosticsPanel diagnostics={p.loaded.diagnostics} />
        </Card>
      ) : (
        <PreviewWorkbench p={p} scenarios={scenarios} />
      )}
    </div>
  );
}
