import type { CompiledNode, Model } from '../model.js';

/** Node `i` of the model, which the model's own indices always name. */
export function nodeAt(model: Model, i: number): CompiledNode {
  const node = model.nodes[i];
  if (!node) throw new Error(`Expected node ${i} of the model`);
  return node;
}
