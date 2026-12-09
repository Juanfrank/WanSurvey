import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../../routes/ui.js';
import { SettingsEditor, type SettingsPart } from '../SettingsEditor.js';
import { type Draft } from '../tree.js';
import { type DraftApi } from '../useDraft.js';

/** One topic of the questionnaire's settings. */
export function SettingsPanel({
  part,
  canEdit,
  draft,
  variables,
  change,
}: {
  part: SettingsPart;
  canEdit: boolean;
  draft: Draft;
  variables: ComponentProps<typeof SettingsEditor>['variables'];
  change: DraftApi['change'];
}) {
  const { t } = useTranslation();
  return (
    <Card>
      <h2 className="sr-only">
        {part === 'modes' ? t('designer.modes') : t(`designer.settings.${part}`)}
      </h2>
      <fieldset disabled={!canEdit} className="min-w-0">
        <SettingsEditor draft={draft} variables={variables} change={change} part={part} />
      </fieldset>
    </Card>
  );
}
