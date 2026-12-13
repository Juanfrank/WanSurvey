import type { Code } from '@wansurvey/schema';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { useConfirm } from '../ui/confirm.js';
import { useQuestionnaireRef } from './context.js';
import { type VersionSummary } from './hooks.js';
import { rulePlace } from './rulePlace.js';
import { type Draft, flatten, isSection, locate, updateNode } from './tree.js';
import { diagnose } from './useDraft.js';
import { nodeName } from './vars.js';

/** At most this many published versions are read to find a removed answer's code. */
const VERSIONS_READ = 20;

type Def = Pick<Draft, 'sections' | 'answerSets'>;

/** Whether a version's definition has a question of this name with an answer of this code. */
function hasCode(def: Def, name: string, code: Code): boolean {
  return flatten(def as Draft).some(({ node }) => {
    if (isSection(node) || node.kind !== 'question' || node.name !== name) return false;
    const options = node.answerSetId ? def.answerSets?.[node.answerSetId] : node.options;
    return (options ?? []).some((o) => String(o.code) === String(code));
  });
}

/** Published (or retired) versions whose question `name` has an answer with `code`. */
async function versionsWithCode(
  qc: QueryClient,
  projectId: string,
  qid: string,
  name: string,
  code: Code,
): Promise<number[]> {
  const base = `/projects/${projectId}/questionnaires/${qid}/versions`;
  const versions = await qc.fetchQuery({
    queryKey: ['versions', qid],
    queryFn: () => api<VersionSummary[]>(base),
  });
  const newest = [...versions].sort((a, b) => b.version - a.version).slice(0, VERSIONS_READ);
  const found = await Promise.all(
    newest.map(async (v) => {
      const { definition } = await qc.fetchQuery({
        queryKey: ['version', qid, v.version],
        queryFn: () => api<{ definition: Def }>(`${base}/${v.version}`),
        staleTime: Infinity,
      });
      return hasCode(definition, name, code) ? v.version : null;
    }),
  );
  return found.filter((v): v is number => v !== null).sort((a, b) => a - b);
}

/**
 * Asked before an answer of question `questionId` is removed: when the code is in a published
 * version (interviews may hold it) or a rule compares with it, the person is told where and
 * confirms. Resolves true to remove it.
 */
export function useOptionRemovalCheck(draft: Draft, questionId: string) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const ref = useQuestionnaireRef();
  return useCallback(
    async (row: { code: Code }): Promise<boolean> => {
      const at = locate(draft, questionId);
      const q = at?.node;
      if (!q || isSection(q) || q.kind !== 'question') return true;
      const code = row.code;
      // The rules that compare the question with this code: new "not an answer" problems once
      // the answer is gone.
      const mine = (x: ReturnType<typeof diagnose>['diagnostics'][number]) =>
        x.code === 'unknown_code' &&
        x.msg?.params?.name === q.name &&
        x.msg.params.code === String(code);
      const key = (x: { itemId?: string; field?: string }) => `${x.itemId}|${x.field}`;
      const already = new Set(diagnose(draft).diagnostics.filter(mine).map(key));
      const after = updateNode(draft, questionId, (n) =>
        'options' in n
          ? { ...n, options: (n.options ?? []).filter((o) => String(o.code) !== String(code)) }
          : n,
      );
      const uses = diagnose(after)
        .diagnostics.filter((x) => mine(x) && !already.has(key(x)))
        .filter((x, i, all) => all.findIndex((y) => key(y) === key(x)) === i)
        .map((x) => {
          const node = x.itemId ? locate(draft, x.itemId)?.node : undefined;
          const where = node ? nodeName(node) : (x.itemId ?? '');
          const place = rulePlace(t, x.field, node);
          return place ? t('designer.optRemove.use', { where, place }) : where;
        });
      // Without a connection the versions are not known: the rules alone are said.
      const versions = ref
        ? await versionsWithCode(qc, ref.projectId, ref.qid, q.name, code).catch(() => [])
        : [];
      if (!uses.length && !versions.length) return true;
      const parts = [
        versions.length
          ? t('designer.optRemove.published', {
              count: versions.length,
              code: String(code),
              versions: versions.join(', '),
            })
          : null,
        uses.length
          ? `${t('designer.optRemove.rules', { count: uses.length })}\n${uses
              .map((u) => `• ${u}`)
              .join('\n')}`
          : null,
        t(versions.length ? 'designer.optRemove.instead' : 'designer.optRemove.fixRules'),
      ];
      return confirm({
        title: t('designer.optRemove.title', { code: String(code), name: q.name }),
        message: parts.filter(Boolean).join('\n\n'),
        confirmLabel: t('designer.optRemove.confirm'),
        danger: true,
      });
    },
    [draft, questionId, t, confirm, qc, ref],
  );
}
