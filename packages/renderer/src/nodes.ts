import { own, type CompiledQuestionnaire } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';

/**
 * The compiled node of an item on the interview's path. The engine builds the path from these
 * very nodes, so a trace entry always has one.
 */
export function nodeOf(compiled: CompiledQuestionnaire, id: string) {
  const index = must(own(compiled.byId, id), `item ${id} in the compiled questionnaire`);
  return must(compiled.nodes[index], `the node of item ${id}`);
}
