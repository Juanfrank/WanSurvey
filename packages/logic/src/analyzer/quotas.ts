import { must } from '@wansurvey/schema';
import type { Model } from '../model.js';
import { typecheck } from '../typecheck.js';
import { syntaxMessage } from './expressions.js';
import type { Diagnostic } from './types.js';

export function checkQuotas(
  model: Model,
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  for (const q of model.quotas) {
    const field = `quotas.${q.id}`;
    if (!q.expr.ast) {
      const error = must(q.expr.error, 'the parse error of an expression with no tree');
      add({
        severity: 'error',
        code: 'syntax',
        message: error.message,
        msg: syntaxMessage(error),
        field,
        span: error.span,
      });
      continue;
    }
    const { issues } = typecheck(q.expr.ast, { vars: model.vars, rosterChain: [], specialCodes });
    for (const i of issues) add({ ...i, field });
  }
  // The aim of a cell cannot be above its cap: the cap closes it first.
  for (const q of model.quotas)
    if (q.target != null && q.target > q.max)
      add({
        severity: 'error',
        code: 'quota_target_over_max',
        message: `The target of quota ${q.name} (${q.target}) is above its maximum (${q.max})`,
        msg: {
          id: 'quota_target_over_max',
          params: { name: q.name, target: q.target, max: q.max },
        },
        field: `quotas.${q.id}.target`,
      });
}
