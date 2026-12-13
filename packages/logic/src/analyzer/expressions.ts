import { must } from '@wansurvey/schema';
import { type CompiledNode, type Model, nodeExpressions } from '../model.js';
import { type StaticType, typecheck } from '../typecheck.js';
import { own } from '../values.js';
import type { LogicSyntaxError } from '../lexer.js';
import type { Diagnostic } from './types.js';

/**
 * A syntax error as a translatable message: what is wrong (`syntax_word`: "write `and` instead
 * of `y`"…) and where (`at`, from 1). An error with no reason of its own says only where.
 */
export function syntaxMessage(error: Pick<LogicSyntaxError, 'span' | 'msg'>) {
  const at = error.span.start + 1;
  return error.msg
    ? { id: error.msg.id, params: { ...error.msg.params, at } }
    : { id: 'syntax', params: { at } };
}

/** Which nodes may an expression attached to `node` read? Earlier ones (and its own answer for checks). */
export function checkForwardRefs(
  model: Model,
  node: CompiledNode,
  field: string,
  refs: string[],
  allowSelf: boolean,
  add: (d: Diagnostic) => void,
  code = 'forward_reference',
) {
  for (const ref of refs) {
    const v = own(model.vars, ref);
    if (!v) continue;
    const ownSubtree = field === 'rowLabel' && v.node > node.index && v.node <= node.end;
    if (v.node < node.index || ownSubtree) continue;
    if (v.node === node.index) {
      if (allowSelf) continue;
      if (node.kind === 'computed' && field === 'formula') {
        add({
          severity: 'error',
          code: 'computed_cycle',
          message: `Computed variable ${ref} refers to itself`,
          msg: { id: 'self_reference', params: { name: ref } },
          itemId: node.id,
          field,
        });
        continue;
      }
    }
    add({
      severity: 'error',
      code,
      message:
        code === 'missing_pipe'
          ? `Pipe {{${ref}}} refers to a question that is asked later, so it would be empty here`
          : `${field} refers to ${ref}, which is asked later (forward reference)`,
      msg: {
        id: code === 'missing_pipe' ? 'pipe_later' : 'forward_reference',
        params: { name: ref },
      },
      itemId: node.id,
      field,
    });
  }
}

export const SELF_FIELDS = /^(validations\.|skips\[|endIf\[)/;

export function exprChain(node: CompiledNode, field: string): string[] {
  return node.kind === 'roster' && field === 'rowLabel'
    ? [...node.rosterChain, must(node.name, 'the name of a roster node')]
    : node.rosterChain;
}

export function checkExpressions(
  model: Model,
  node: CompiledNode,
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  for (const { field, expr } of nodeExpressions(node)) {
    if (!expr.ast) {
      const error = must(expr.error, 'the parse error of an expression with no tree');
      add({
        severity: 'error',
        code: 'syntax',
        message: error.message,
        msg: syntaxMessage(error),
        itemId: node.id,
        field,
        span: error.span,
      });
      continue;
    }
    const { type, issues } = typecheck(expr.ast, {
      vars: model.vars,
      rosterChain: exprChain(node, field),
      codeBound: field === 'optionFilter',
      specialCodes,
    });
    for (const i of issues) add({ ...i, itemId: node.id, field });
    checkForwardRefs(model, node, field, expr.refs, SELF_FIELDS.test(field), add);

    if (field === 'count' && !['number', 'any', 'code'].includes(type.t)) {
      add({
        severity: 'error',
        code: 'type_mismatch',
        message: 'Roster count must be a number',
        msg: { id: 'roster_count_number' },
        itemId: node.id,
        field,
      });
    }
    if (field === 'formula' && node.kind === 'computed') {
      const declared = (node.def as { valueType: string }).valueType;
      if (!compatible(declared, type)) {
        const name = must(node.name, 'the name of a computed node');
        add({
          severity: 'warning',
          code: 'type_mismatch',
          message: `Formula returns ${type.t} but ${name} is declared as ${declared}`,
          msg: { id: 'formula_type', params: { got: type.t, name, declared } },
          itemId: node.id,
          field,
        });
      }
    }
  }
}

export function compatible(declared: string, t: StaticType): boolean {
  if (t.t === 'any' || t.t === 'null') return true;
  if (declared === t.t) return true;
  if ((declared === 'code' || declared === 'number') && (t.t === 'number' || t.t === 'code'))
    return true;
  if ((declared === 'date' || declared === 'string') && (t.t === 'date' || t.t === 'string'))
    return true;
  return false;
}
