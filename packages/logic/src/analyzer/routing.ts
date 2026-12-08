import type { Question } from '@wansurvey/schema';
import { SKIP_END, SKIP_END_ROW } from '@wansurvey/schema/constants';
import { type CompiledNode, type Model, isAncestor } from '../model.js';
import type { Diagnostic } from './types.js';
import { nodeAt } from './shared.js';

export function checkSkips(model: Model, node: CompiledNode, add: (d: Diagnostic) => void) {
  node.skips.forEach((skip, i) => {
    const field = `skips[${i}]`;
    if (skip.target === null) {
      add({
        severity: 'error',
        code: 'unknown_skip_target',
        message: `Skip target '${skip.to}' does not exist`,
        msg: { id: 'unknown_skip_target', params: { target: skip.to } },
        itemId: node.id,
        field,
      });
      return;
    }
    if (skip.target === SKIP_END) return;
    if (skip.target === SKIP_END_ROW) {
      if (node.rosterChain.length === 0) {
        add({
          severity: 'error',
          code: 'skip_scope',
          message: 'END_ROW can only be used inside a roster',
          msg: { id: 'end_row_outside' },
          itemId: node.id,
          field,
        });
      }
      return;
    }
    const target = nodeAt(model, skip.target);
    if (target.index <= node.index || isAncestor(model.nodes, target.index, node.index)) {
      add({
        severity: 'error',
        code: 'backward_skip',
        message: `Skip to ${target.id} goes backwards`,
        msg: { id: 'backward_skip', params: { target: target.id } },
        itemId: node.id,
        field,
      });
      return;
    }
    if (target.rosterChain.join('.') !== node.rosterChain.join('.')) {
      add({
        severity: 'error',
        code: 'skip_scope',
        message: `Skip to ${target.id} crosses a roster boundary; use END_ROW to finish the current row`,
        msg: { id: 'skip_crosses_roster', params: { target: target.id } },
        itemId: node.id,
        field,
      });
    }
  });
}

/** Link parameters: one question each, outside rosters; a prefill mode needs a prefill. */
export function checkLinkParams(model: Model, add: (d: Diagnostic) => void) {
  const seen = new Map<string, string>();
  for (const node of model.nodes) {
    if (node.kind !== 'question') continue;
    const q = node.def as Question;
    const at = { itemId: node.id };
    if (q.urlParam) {
      const other = seen.get(q.urlParam);
      if (other)
        add({
          severity: 'error',
          code: 'duplicate_url_param',
          message: `${q.name} and ${other} take the same link parameter '${q.urlParam}'`,
          msg: { id: 'duplicate_url_param', params: { name: q.name, other, param: q.urlParam } },
          ...at,
          field: 'urlParam',
        });
      else seen.set(q.urlParam, q.name);
      if (node.rosterChain.length)
        add({
          severity: 'error',
          code: 'url_param_in_roster',
          message: `${q.name} is in a roster; a link parameter cannot answer it`,
          msg: { id: 'url_param_in_roster', params: { name: q.name } },
          ...at,
          field: 'urlParam',
        });
    }
    if (q.prefillMode && q.prefillMode !== 'confirm' && !q.prefill)
      add({
        severity: 'warning',
        code: 'prefill_mode_without_prefill',
        message: `${q.name} uses its prefill as ${q.prefillMode}, but has no prefill`,
        msg: { id: 'prefill_mode_without_prefill', params: { name: q.name } },
        ...at,
        field: 'prefill',
      });
  }
}
