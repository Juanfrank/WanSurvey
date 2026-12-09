import { useTranslation } from 'react-i18next';
import { StartInterviewButton, type StartTarget } from '../CaseInterviews.js';
import type { CaseRow } from '../hooks.js';

/**
 * Start or continue the interview of one's own open case, straight from the list. When there is
 * something to choose, the screen opens the dialog (`onChoose`), out of the row.
 */
export function RowAction({
  projectId,
  r,
  onChoose,
  onError,
}: {
  projectId: string;
  r: CaseRow;
  onChoose(target: StartTarget): void;
  onError(error: unknown): void;
}) {
  const { t } = useTranslation();
  const resume = r.status === 'in_progress';
  return (
    <StartInterviewButton
      projectId={projectId}
      target={{ caseId: r.id, externalId: r.externalId, resume }}
      label={t(resume ? 'common.continue' : 'cases.list.start')}
      ariaLabel={t(resume ? 'cases.list.continueCase' : 'cases.list.startCase', {
        id: r.externalId,
      })}
      onChoose={onChoose}
      onError={onError}
    />
  );
}
