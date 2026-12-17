import type { Question } from '@wansurvey/schema';
import type { Node } from '../ast.js';
import { walkAst } from '../astWalk.js';
import type { CompiledNode, Model } from '../model.js';
import { own } from '../values.js';
import type { Diagnostic } from './types.js';

/** Functions that test for a special answer (or its absence) explicitly. */
const SPECIAL_TESTS = new Set(['isDK', 'isRefused', 'answered']);

const isLiteral = (n: Node) => n.type === 'num' || n.type === 'str' || n.type === 'bool';

/**
 * The questions a condition compares with a value (`X == 2`, `X != 1`, `X in (2, 3)`) outside a
 * `not`: a "Don't know" or "Refused" makes every such comparison false, so the condition does not
 * hold for them. Under a `not` the comparison turns true for them, which is not the case here.
 */
function comparedQuestions(ast: Node): Set<string> {
  const out = new Set<string>();
  walkAst(ast, (n) => {
    if (n.type === 'unary' && n.op === 'not') return false;
    if (n.type === 'binary' && (n.op === '==' || n.op === '!=')) {
      if (n.left.type === 'var' && isLiteral(n.right)) out.add(n.left.name);
      else if (n.right.type === 'var' && isLiteral(n.left)) out.add(n.right.name);
    } else if (n.type === 'in' && n.value.type === 'var' && n.list.every(isLiteral)) {
      out.add(n.value.name);
    }
    return undefined;
  });
  return out;
}

/** The questions whose special answers the condition tests itself (`isDK(X)`, `X == null`…). */
function testedQuestions(ast: Node): Set<string> {
  const out = new Set<string>();
  walkAst(ast, (n) => {
    if (n.type === 'call' && SPECIAL_TESTS.has(n.name) && n.args[0]?.type === 'var')
      out.add(n.args[0].name);
    if (n.type === 'binary' && (n.op === '==' || n.op === '!=')) {
      if (n.right.type === 'null' && n.left.type === 'var') out.add(n.left.name);
      if (n.left.type === 'null' && n.right.type === 'var') out.add(n.right.name);
    }
  });
  return out;
}

/**
 * A skip that holds only for given answers (`D1_INSURED == 2` → D3) lets a "Don't know" or
 * "Refused" fall through to the questions it skips: comparisons with a special answer are false.
 * Warned for a question that offers either code in a mode of the questionnaire, unless the skip
 * tests for the special answer itself.
 */
export function checkSkipSpecials(model: Model, node: CompiledNode, add: (d: Diagnostic) => void) {
  if (!node.skips.length) return;
  const { modes, settings } = model.questionnaire;
  const offered = (kind: 'DK' | 'RF') =>
    modes.some(
      (m) =>
        settings.specialCodes[kind].offeredIn.includes(m) ||
        (m === 'CAWI' && settings.cawiShowSpecialCodes),
    );
  const dk = offered('DK');
  const rf = offered('RF');
  if (!dk && !rf) return;

  node.skips.forEach((skip, i) => {
    const ast = skip.expr.ast;
    if (!ast) return;
    const tested = testedQuestions(ast);
    for (const name of comparedQuestions(ast)) {
      if (tested.has(name)) continue;
      const v = own(model.vars, name);
      const target = v && model.nodes[v.node];
      if (!target || target.kind !== 'question') continue;
      const q = target.def as Question;
      if (!((dk && q.allowDK !== false) || (rf && q.allowRefused !== false))) continue;
      add({
        severity: 'warning',
        code: 'skip_ignores_special',
        message: `A "Don't know" or "Refused" in ${name} does not meet this skip, so the questions it skips are asked; add isDK(${name}) or isRefused(${name}) if they should be skipped too`,
        msg: { id: 'skip_ignores_special', params: { name } },
        itemId: node.id,
        field: `skips[${i}]`,
      });
    }
  });
}
