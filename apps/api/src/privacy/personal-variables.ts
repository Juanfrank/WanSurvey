import type { CompiledQuestionnaire } from '@wansurvey/logic';
import type { Question } from '@wansurvey/schema';

/**
 * Variables of a questionnaire version marked as personal data: each personal question's name and
 * its "Other, specify" text (`NAME_OTHER`). Used wherever personal answers are masked (histories,
 * review) or removed (retention, erasure), so they all follow one rule.
 */
export function personalVariables(compiled: CompiledQuestionnaire): Set<string> {
  const names = new Set<string>();
  for (const n of compiled.nodes) {
    if (n.kind !== 'question') continue;
    const q = n.def as Question;
    if (q.personal) {
      names.add(q.name);
      names.add(`${q.name}_OTHER`);
    }
  }
  return names;
}
