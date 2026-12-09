import { CawiLinks } from './cawi-links.js';
import { GoneException, Injectable } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';
import { InterviewsService, fieldedIn } from '../interviews/interviews.service.js';
import type { CawiTx, TargetView } from './cawi-repo.js';
import { closedCode } from '../questionnaires/state.js';

type TargetRow = TargetView;

/** Which questionnaire a respondent starts, and what a closed one answers. */
@Injectable()
export class CawiTargets {
  constructor(
    private readonly runtime: InterviewsService,
    private readonly links: CawiLinks,
  ) {}

  async openLink(t: CawiTx, projectId: string) {
    const l = await t.openLinkOf(projectId);
    return l ? { ...l, url: `${this.links.webBase}/o/${l.slug}` } : null;
  }

  /**
   * The questionnaire a respondent starts and its version. In the usual case (active, with a
   * published version fielded on the web) one query answers; otherwise the full rules run
   * (continuation, closed questionnaire, errors), as `respondentTarget` and `latestVersion`.
   */
  async startTarget(
    t: CawiTx,
    projectId: string,
    questionnaireId: string,
    known?: TargetRow,
  ): Promise<{
    questionnaireId: string;
    version: { id: string; version: number; compiled: CompiledQuestionnaire };
  }> {
    const row = known ?? (await t.questionnaireTarget(questionnaireId, projectId));
    if (row && !closedCode(row.state) && row.versionId) {
      const compiled = await this.runtime.compiledOf(t, row.versionId);
      if (fieldedIn(compiled, 'CAWI'))
        return {
          questionnaireId,
          version: {
            id: row.versionId,
            version: must(row.version, 'the number of the published version'),
            compiled,
          },
        };
    }
    const target = await this.respondentTarget(t, questionnaireId, projectId);
    const v = await this.runtime.latestVersion(t, projectId, target, 'CAWI');
    return {
      questionnaireId: target,
      version: { id: v.id, version: v.version, compiled: v.compiled },
    };
  }

  /**
   * The questionnaire a respondent starts: this one, or for a completed one the questionnaire
   * it continues in. A disabled one, or a completed one without continuation, answers 410 with
   * the reason and, when the project's open link leads somewhere open, where to go on (`next`).
   */
  private async respondentTarget(tx: CawiTx, questionnaireId: string, projectId: string) {
    const q = await tx.questionnaireState(questionnaireId);
    const code = closedCode(q?.state);
    if (!code) return questionnaireId;
    const successorId = q?.successorId;
    if (code === 'QUESTIONNAIRE_COMPLETED' && successorId) {
      const next = await tx.questionnaireState(successorId);
      if (next?.state === 'active') return successorId;
    }
    let next: string | null = null;
    const link = await this.openLink(tx, projectId);
    if (link?.active && link.questionnaireId !== questionnaireId) {
      const l = await tx.questionnaireState(link.questionnaireId);
      if (l?.state === 'active') next = `/o/${link.slug}`;
    }
    throw new GoneException({ code, message: 'This survey is closed', next });
  }
}
