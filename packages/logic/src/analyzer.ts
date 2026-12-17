import type { Questionnaire } from '@wansurvey/schema';
import { buildModel } from './model.js';
import type { AnalysisResult, Diagnostic } from './analyzer/types.js';
import { checkExpressions } from './analyzer/expressions.js';
import { checkLinkParams, checkSkips } from './analyzer/routing.js';
import { checkQuestion } from './analyzer/questions.js';
import { checkMethod, checkRoster, checkVariants } from './analyzer/method.js';
import { checkScripts, checkTexts, checkTranslations } from './analyzer/texts.js';
import { checkItemOrders } from './analyzer/order.js';
import { checkComputedCycles, checkUnreachable } from './analyzer/reachability.js';
import { checkQuotas } from './analyzer/quotas.js';
import { checkPersonalBeforeNotice } from './analyzer/notice.js';
import { checkSkipSpecials } from './analyzer/specials.js';

export type { Diagnostic, AnalysisResult } from './analyzer/types.js';
export { MAX_GRID_ROWS, MAX_SCALE_POINTS } from './analyzer/method.js';

/** Publish-time static analysis. Publishing is blocked when any diagnostic is an error. */
export function analyze(questionnaire: Questionnaire): AnalysisResult {
  const model = buildModel(questionnaire);
  const diagnostics: Diagnostic[] = [];
  const add = (d: Diagnostic) => diagnostics.push(d);

  for (const p of model.problems)
    add({
      severity: 'error',
      code: p.code,
      message: p.message,
      msg: { id: p.code, params: p.params ?? {} },
      ...(p.itemId === undefined ? {} : { itemId: p.itemId }),
    });

  const specialCodes = Object.values(questionnaire.settings.specialCodes).map((s) => s.code);

  for (const node of model.nodes) {
    checkExpressions(model, node, specialCodes, add);
    checkSkips(model, node, add);
    checkSkipSpecials(model, node, add);
    if (node.kind === 'question') {
      checkQuestion(model, node, specialCodes, add);
      checkMethod(model, node, add);
    }
    if (node.kind === 'roster') checkRoster(node, add);
    checkVariants(node, questionnaire.modes, add);
    checkTexts(model, node, specialCodes, add);
  }
  checkLinkParams(model, add);
  checkUnreachable(model, add);
  checkComputedCycles(model, add);
  checkQuotas(model, specialCodes, add);
  checkScripts(model, specialCodes, add);
  checkTranslations(questionnaire, add);
  checkItemOrders(model, add);
  checkPersonalBeforeNotice(model, add);

  return { model, diagnostics, canPublish: !diagnostics.some((d) => d.severity === 'error') };
}
