import {
  type LocalizedText,
  type Question,
  type Questionnaire,
  type Script,
  must,
} from '@wansurvey/schema';
import type { Node } from '../ast.js';
import { collectIdentifiers } from '../astWalk.js';
import type { CompiledNode, Model } from '../model.js';
import {
  TemplateError,
  hasPipes,
  parseTemplate,
  templateBlankableFields,
  templateExpressions,
  templateFilterProblems,
} from '../piping.js';
import { typecheck } from '../typecheck.js';
import { own } from '../values.js';
import type { Diagnostic } from './types.js';
import { checkForwardRefs } from './expressions.js';
import { extractTexts } from '../translations.js';

// --- texts and pipes ---------------------------------------------------------

export function nodeTexts(
  model: Model,
  node: CompiledNode,
): { field: string; text: LocalizedText; allowSelf: boolean }[] {
  const out: { field: string; text: LocalizedText; allowSelf: boolean }[] = [];
  const def = node.def as {
    text?: LocalizedText;
    title?: LocalizedText;
    variants?: Record<
      string,
      | { text?: LocalizedText; interviewerInstruction?: LocalizedText; helpText?: LocalizedText }
      | undefined
    >;
  };
  if (node.kind === 'question' || node.kind === 'static')
    out.push({
      field: 'text',
      text: must(def.text, 'the text of a question or static text'),
      allowSelf: false,
    });
  if ((node.kind === 'section' || node.kind === 'block' || node.kind === 'roster') && def.title) {
    out.push({ field: 'title', text: def.title, allowSelf: false });
  }
  for (const [mode, v] of Object.entries(def.variants ?? {})) {
    if (!v) continue;
    if (v.text) out.push({ field: `variants.${mode}.text`, text: v.text, allowSelf: false });
    if (v.interviewerInstruction)
      out.push({
        field: `variants.${mode}.interviewerInstruction`,
        text: v.interviewerInstruction,
        allowSelf: false,
      });
    if (v.helpText)
      out.push({ field: `variants.${mode}.helpText`, text: v.helpText, allowSelf: false });
  }
  if (node.kind === 'question') {
    const q = node.def as Question;
    (q.options ?? []).forEach((o, i) =>
      out.push({ field: `options[${i}].label`, text: o.label, allowSelf: false }),
    );
    // A shared answer set's labels are piped where each question using it is shown.
    if (!q.options?.length && q.answerSetId)
      (own(model.questionnaire.answerSets, q.answerSetId) ?? []).forEach((o, i) =>
        out.push({
          field: `answerSets.${q.answerSetId}[${i}].label`,
          text: o.label,
          allowSelf: false,
        }),
      );
    (q.validations ?? []).forEach((v) =>
      out.push({ field: `validations.${v.id}.message`, text: v.message, allowSelf: true }),
    );
  }
  return out;
}

export function checkTemplate(
  model: Model,
  node: CompiledNode,
  field: string,
  text: LocalizedText,
  allowSelf: boolean,
  chain: string[],
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  const blankable = new Set<string>();
  for (const [lang, src] of Object.entries(text)) {
    if (!hasPipes(src)) continue;
    let exprs: { src: string; node: Node }[];
    try {
      const segments = parseTemplate(src);
      exprs = templateExpressions(segments);
      for (const f of templateBlankableFields(segments)) blankable.add(f);
      for (const problem of templateFilterProblems(segments))
        add({
          severity: 'error',
          code: 'pipe_syntax',
          message: `${problem} (${lang})`,
          msg: { id: 'pipe_syntax', params: { lang } },
          itemId: node.id,
          field,
        });
    } catch (e) {
      if (e instanceof TemplateError) {
        add({
          severity: 'error',
          code: 'pipe_syntax',
          message: `${e.message} (${lang})`,
          msg: { id: 'pipe_syntax', params: { lang } },
          itemId: node.id,
          field,
        });
        continue;
      }
      throw e;
    }
    for (const e of exprs) {
      const { issues } = typecheck(e.node, { vars: model.vars, rosterChain: chain, specialCodes });
      for (const i of issues) {
        add({
          ...i,
          code: i.code === 'unknown_variable' ? 'missing_pipe' : i.code,
          message: i.code === 'unknown_variable' ? `Pipe {{${e.src}}}: ${i.message}` : i.message,
          ...(i.code === 'unknown_variable'
            ? { msg: { id: 'missing_pipe', params: { pipe: e.src } } }
            : {}),
          itemId: node.id,
          field,
        });
      }
      const refs = new Set<string>();
      collectExprRefs(e.node, refs);
      checkForwardRefs(model, node, field, [...refs], allowSelf, add, 'missing_pipe');
    }
  }
  // A case or respondent field can come blank ("una encuesta en ."): suggest a fallback text.
  for (const pipe of blankable)
    add({
      severity: 'warning',
      code: 'pipe_may_be_empty',
      message: `{{${pipe}}} may be blank for some cases; add a fallback text, e.g. {{${pipe} | default:"…"}}`,
      msg: { id: 'pipe_may_be_empty', params: { pipe } },
      itemId: node.id,
      field,
    });
}

export function collectExprRefs(node: Node, out: Set<string>) {
  for (const name of collectIdentifiers(node)) out.add(name);
}

export function checkTexts(
  model: Model,
  node: CompiledNode,
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  for (const { field, text, allowSelf } of nodeTexts(model, node)) {
    const chain =
      node.kind === 'roster'
        ? [...node.rosterChain, must(node.name, 'the name of a roster node')]
        : node.rosterChain;
    checkTemplate(model, node, field, text, allowSelf, chain, specialCodes, add);
  }
}

/**
 * Every text the questionnaire shows, by the same rule: empty in the main language is the text
 * missing, empty in another one a translation missing. It used to look only at the wording and
 * titles of items, so an option, a check's message or the questionnaire's title left
 * untranslated published as "no errors", and a respondent saw it in another language. A text the
 * questionnaire may leave out (a unit, a mode's own wording) is only checked once it has one.
 * Special codes' labels fall back to the interface's own words, so they are never missing.
 */
export function checkTranslations(questionnaire: Questionnaire, add: (d: Diagnostic) => void) {
  const [main, ...others] = questionnaire.languages;
  if (main === undefined) return;
  for (const e of extractTexts(questionnaire)) {
    if (e.key.startsWith('special.')) continue;
    const has = (l: string) => !!e.texts[l]?.trim();
    if (e.optional && !questionnaire.languages.some(has)) continue;
    const where = { ...(e.itemId === undefined ? {} : { itemId: e.itemId }), field: e.field };
    if (!has(main))
      add({
        severity: 'error',
        code: 'missing_text',
        message: `Missing text (${main})`,
        msg: { id: 'missing_text', params: { lang: main } },
        ...where,
      });
    const missing = others.filter((l) => !has(l));
    if (missing.length)
      add({
        severity: 'error',
        code: 'missing_translation',
        message: `Missing ${missing.join(', ')} translation`,
        msg: { id: 'missing_translation', params: { langs: missing.join(', ') } },
        ...where,
      });
  }
}

export function checkScripts(
  model: Model,
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  for (const script of model.questionnaire.scripts) {
    if (!script.modes.some((m) => model.questionnaire.modes.includes(m)))
      add({
        severity: 'warning',
        code: 'script_unused_mode',
        message: `Script ${script.id} is for modes this questionnaire does not use`,
        msg: { id: 'script_unused_mode', params: { name: script.id } },
        field: `scripts.${script.id}`,
      });
    const anchorIndex = scriptAnchorIndex(model, script);
    if (anchorIndex === null) {
      add({
        severity: 'error',
        code: 'unknown_script_anchor',
        message: `Script ${script.id} is attached to an unknown item`,
        msg: { id: 'unknown_script_anchor', params: { name: script.id } },
        field: `scripts.${script.id}`,
      });
      continue;
    }
    // Pseudo-node positioned where the script is shown.
    const pseudo: CompiledNode = {
      index: anchorIndex,
      id: `script:${script.id}`,
      kind: 'static',
      parent: null,
      children: [],
      end: anchorIndex,
      rosterChain:
        anchorIndex < model.nodes.length ? (model.nodes[anchorIndex]?.rosterChain ?? []) : [],
      def: { id: script.id, kind: 'static', text: script.body },
      validations: [],
      skips: [],
      endIf: [],
    };
    checkTemplate(model, pseudo, 'body', script.body, false, pseudo.rosterChain, specialCodes, add);
  }
}

export function scriptAnchorIndex(model: Model, script: Script): number | null {
  switch (script.anchor.at) {
    case 'start':
    case 'callOutcome':
      return 0;
    case 'end':
      return model.nodes.length;
    case 'section':
      return own(model.byId, script.anchor.sectionId) ?? null;
    case 'item':
      return own(model.byId, script.anchor.itemId) ?? null;
  }
}
