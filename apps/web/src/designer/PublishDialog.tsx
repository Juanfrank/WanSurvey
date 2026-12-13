import { useQueryClient } from '@tanstack/react-query';
import type { BreakingChange } from '@wansurvey/logic';
import type { MappingAction, VersionMapping } from '@wansurvey/schema';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { Button } from '../routes/ui.js';
import { toLiteral } from './ConditionBuilder.js';
import { ApprovalSection, approvedToPublish, useApproval } from './ApprovalSection.js';
import { Dialog } from '../ui/Dialog.js';
import { controlCls } from '../ui/fields.js';
import { useFieldwork, type PublishCheckResult } from './hooks.js';
import type { Draft } from './tree.js';
import { variablesOf } from './vars.js';
import { rulePlace, textPlace } from './rulePlace.js';
import { localiseCheck, localiseDiagnostic, localiseMapping } from '../i18n-messages.js';

/**
 * Saves the draft, runs every publish check on the server and, when breaking changes need it,
 * collects the mapping from the previous version before publishing.
 */
export function PublishDialog({
  projectId,
  qid,
  draft,
  flush,
  onClose,
  onPublished,
  onGoTo,
}: {
  projectId: string;
  qid: string;
  draft: Draft;
  flush(): Promise<number | null>;
  onClose(): void;
  onPublished(version: number): void;
  /**
   * Closes the dialog on the item a problem is in, or on the questionnaire's settings for a
   * problem of the questionnaire itself (its title).
   */
  onGoTo?(itemId: string | null): void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [revision, setRevision] = useState<number | null>(null);
  const [check, setCheck] = useState<PublishCheckResult | null>(null);
  /** The mapping `check` was made with: while it is not the one on screen, a check is pending. */
  const [checkedMapping, setCheckedMapping] = useState<VersionMapping | null>(null);
  const [mapping, setMapping] = useState<VersionMapping>({});
  const [error, setError] = useNote();
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const approval = useApproval(projectId, qid, revision !== null);
  const fieldwork = useFieldwork(projectId, qid);
  const url = `/projects/${projectId}/questionnaires/${qid}`;
  const vars = variablesOf(draft, draft.defaultLanguage);

  useEffect(() => {
    void (async () => {
      const rev = await flush();
      if (rev === null) setError({ key: 'designer.publish.saveFirst' });
      else setRevision(rev);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saves the draft once, on opening
  }, []);

  useEffect(() => {
    if (revision === null) return;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const res = await api<PublishCheckResult>(`${url}/publish-check`, {
          method: 'POST',
          body: { mapping },
        });
        if (mine === seq.current) {
          setCheck(res);
          setCheckedMapping(mapping);
        }
      } catch (e) {
        setError({ error: e });
        // Publishing does not wait for a check that failed: the server checks again on publish.
        if (mine === seq.current) setCheckedMapping(mapping);
      }
    }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-checks when the revision, mapping or address change
  }, [revision, mapping, url]);

  const publish = async () => {
    if (revision === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ version: number }>(`${url}/publish`, {
        method: 'POST',
        body: { baseRevision: revision, ...(check?.breaking.length ? { mapping } : {}) },
      });
      await qc.invalidateQueries({ queryKey: ['versions', qid] });
      // The project's questionnaire list shows the latest version and its status.
      await qc.invalidateQueries({ queryKey: ['questionnaires'] });
      await qc.invalidateQueries({ queryKey: ['data-questionnaires'] });
      onPublished(res.version);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PUBLISH_BLOCKED') {
        setCheck({ ...(e.body.check as PublishCheckResult), draftRevision: revision });
        setCheckedMapping(mapping);
      } else setError({ error: e });
    } finally {
      setBusy(false);
    }
  };

  const errors = check?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const failing = check?.scenarios.filter((s) => !s.passed) ?? [];
  const nextVersion = (check?.previousVersion ?? 0) + 1;
  // Just after a choice in the mapping, the last check's problems may be about the choice before
  // it ("Choose what happens to A_WORK" once it is chosen): they wait for the new check.
  const stale = checkedMapping !== mapping;

  return (
    <Dialog
      title={t('designer.publish.title')}
      onClose={onClose}
      wide
      // The actions stay in view at the foot while a long mapping scrolls (R5).
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!check?.ok || stale || busy || !approvedToPublish(approval.data)}
            onClick={() => void publish()}
          >
            {t('designer.publish.publishVersion', { version: nextVersion })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5 text-sm" aria-busy={!check}>
        {error ? (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-ink-800">
            {error}
          </p>
        ) : null}
        {!check && !error ? <p role="status">{t('designer.publish.checking')}</p> : null}
        {check ? (
          <>
            <ul className="flex flex-col gap-1" aria-label={t('designer.publish.checks')}>
              <CheckLine
                ok={!check.schemaIssues.length && !errors.length}
                text={
                  check.schemaIssues.length || errors.length
                    ? t('designer.publish.errors', {
                        count: check.schemaIssues.length + errors.length,
                      })
                    : t('designer.publish.noErrors')
                }
              />
              <CheckLine
                ok={!failing.length}
                text={
                  check.scenarios.length === 0
                    ? t('designer.publish.noScenarios')
                    : failing.length
                      ? t('designer.publish.scenariosFailed', {
                          count: failing.length,
                          total: check.scenarios.length,
                        })
                      : t('designer.publish.scenariosPassed', { count: check.scenarios.length })
                }
              />
              <CheckLine
                ok={!check.mappingProblems.length}
                text={
                  check.previousVersion === null
                    ? t('designer.publish.firstVersion')
                    : check.breaking.length
                      ? t('designer.publish.breaking', { count: check.breaking.length })
                      : t('designer.publish.compatible', { version: check.previousVersion })
                }
              />
              {check.noticeMissing ? (
                <CheckLine
                  ok={false}
                  text={t(
                    check.noticeReason === 'sensitive'
                      ? 'designer.publish.noticeMissingSensitive'
                      : 'designer.publish.noticeMissing',
                  )}
                />
              ) : null}
              {check.ageScreenMissing ? (
                <CheckLine ok={false} text={t('designer.publish.ageScreenMissing')} />
              ) : null}
              {check.unchanged ? (
                <CheckLine
                  ok={false}
                  text={t('designer.publish.unchanged', { version: check.previousVersion })}
                />
              ) : null}
            </ul>

            {/* What publishing does to fieldwork: the new interviews take this version, the
                ones under way keep theirs (a respondent halfway through a web survey stays on
                the questions they started with); in a draft, it reaches nobody yet. */}
            {fieldwork.open || fieldwork.projectStatus === 'draft' ? (
              <p
                className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-ink-900"
                data-testid="publish-effect"
              >
                {fieldwork.projectStatus === 'draft'
                  ? t('designer.publish.effectDraft', { version: nextVersion })
                  : fieldwork.inProgress
                    ? t('designer.publish.effectOpen', {
                        version: nextVersion,
                        count: fieldwork.inProgress,
                      })
                    : t('designer.publish.effectOpenNone', { version: nextVersion })}
              </p>
            ) : null}

            {check.schemaIssues.slice(0, 8).map((i, n) => (
              <p key={`s${n}`} className="-mt-3 pl-6 text-red-ink-800">
                {`${i.path}: ${i.message}`}
              </p>
            ))}
            {errors.slice(0, Math.max(0, 8 - check.schemaIssues.length)).map((d, n) => {
              // Where the problem is, with the way there: "Go to A1 · Missing translation: en
              // (in option 2)". A problem of the questionnaire itself leads to its settings.
              const place = rulePlace(t, d.field) ?? textPlace(t, d.field, !!d.itemId);
              const onItem = !!d.itemId || d.field === 'title';
              return (
                <p key={`d${n}`} className="-mt-3 pl-6 text-red-ink-800">
                  {onGoTo && onItem ? (
                    <>
                      <button
                        type="button"
                        className="touch-link font-medium text-indigo-ink-700 underline"
                        onClick={() => onGoTo(d.itemId ?? null)}
                      >
                        {d.itemId
                          ? t('designer.goTo', { id: d.itemId })
                          : t('designer.publish.goToSettings')}
                      </button>{' '}
                    </>
                  ) : d.itemId ? (
                    <span className="font-mono">{d.itemId} </span>
                  ) : null}
                  {localiseDiagnostic(t, d)}
                  {place ? ` ${t('designer.rule.in', { place })}` : null}
                </p>
              );
            })}

            {failing.map((s) => (
              <div key={s.id} className="-mt-3 pl-6">
                <p className="font-medium">{s.name}</p>
                <ul className="list-disc pl-5 text-red-ink-800">
                  {s.checks
                    .filter((c) => !c.passed)
                    .map((c, i) => (
                      <li key={i}>
                        {localiseCheck(t, c)}
                        {c.detail && !c.msg ? ` — ${c.detail}` : ''}
                      </li>
                    ))}
                </ul>
              </div>
            ))}

            {revision !== null ? (
              <ApprovalSection
                projectId={projectId}
                qid={qid}
                revision={revision}
                state={approval.data}
              />
            ) : null}

            {check.breaking.length ? (
              <section aria-labelledby="mapping-h" className="flex flex-col gap-3">
                <h3 id="mapping-h" className="font-semibold">
                  {t('designer.publish.mappingTitle', { version: check.previousVersion })}
                </h3>
                <p className="text-slate-600">{t('designer.publish.mappingHelp')}</p>
                {check.breaking.map((b) => (
                  <MappingRow
                    key={b.id}
                    change={b}
                    action={mapping[b.id]}
                    variables={vars}
                    problems={
                      stale
                        ? []
                        : check.mappingProblems
                            .filter((p) => p.changeId === b.id)
                            .map((p) => localiseMapping(t, p))
                    }
                    onChange={(a) =>
                      setMapping((m) => {
                        const next = { ...m };
                        if (a) next[b.id] = a;
                        else delete next[b.id];
                        return next;
                      })
                    }
                  />
                ))}
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

function CheckLine({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className="flex items-start gap-2" data-ok={ok}>
      <span aria-hidden className={ok ? 'text-emerald-ink-700' : 'text-red-ink-700'}>
        {ok ? '✓' : '✕'}
      </span>
      <span>
        <span className="sr-only">{ok ? '✓ ' : '✕ '}</span>
        {text}
      </span>
    </li>
  );
}

function MappingRow({
  change,
  action,
  variables,
  problems,
  onChange,
}: {
  change: BreakingChange;
  action: MappingAction | undefined;
  variables: ReturnType<typeof variablesOf>;
  problems: string[];
  onChange(a: MappingAction | undefined): void;
}) {
  const { t } = useTranslation();
  const current = variables.find((v) => v.name === change.variable);
  return (
    <fieldset
      className="flex flex-col gap-2 rounded-md border border-slate-200 p-3"
      data-testid="mapping"
    >
      <legend className="px-1 font-medium">
        <span className="font-mono">{change.variable}</span> —{' '}
        {t(`designer.publish.kind.${change.kind}`, {
          codes: (change.removedCodes ?? []).join(', '),
        })}
      </legend>
      <div className="flex flex-wrap gap-4">
        {change.allowed.map((a) => (
          <label key={a} className="flex items-center gap-1.5">
            <input
              type="radio"
              name={`map-${change.id}`}
              checked={action?.action === a}
              onChange={() =>
                onChange(
                  a === 'drop'
                    ? { action: 'drop' }
                    : a === 'rename'
                      ? { action: 'rename', to: '' }
                      : {
                          action: 'recode',
                          map: Object.fromEntries(
                            (change.removedCodes ?? []).map((c) => [String(c), null]),
                          ),
                        },
                )
              }
            />
            {t(`designer.publish.action.${a}`)}
          </label>
        ))}
      </div>
      {action?.action === 'rename' ? (
        <label className="flex items-center gap-2">
          <span>{t('designer.publish.renameTo')}</span>
          <select
            className={`${controlCls} w-auto`}
            value={action.to}
            onChange={(e) => onChange({ action: 'rename', to: e.target.value })}
          >
            <option value="">{t('designer.cond.pick')}</option>
            {variables.map((v) => (
              <option key={v.name} value={v.name}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {action?.action === 'recode' ? (
        <div className="overflow-x-auto">
          <table className="w-auto text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-600">
                <th scope="col" className="pr-4 font-medium">
                  {t('designer.publish.oldCode')}
                </th>
                <th scope="col" className="font-medium">
                  {t('designer.publish.newCode')}
                </th>
              </tr>
            </thead>
            <tbody>
              {(change.removedCodes ?? []).map((c) => (
                <tr key={String(c)}>
                  <td className="pr-4 font-mono">{String(c)}</td>
                  <td>
                    <select
                      className={`${controlCls} w-auto`}
                      aria-label={t('designer.publish.newCodeFor', { code: String(c) })}
                      value={action.map[String(c)] === null ? '' : String(action.map[String(c)])}
                      onChange={(e) =>
                        onChange({
                          action: 'recode',
                          map: {
                            ...action.map,
                            [String(c)]: e.target.value === '' ? null : toLiteral(e.target.value),
                          },
                        })
                      }
                    >
                      <option value="">{t('designer.publish.discard')}</option>
                      {(current?.codes ?? []).map((nc) => (
                        <option key={String(nc.code)} value={String(nc.code)}>
                          {nc.code} · {nc.label}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {problems.length ? (
        <ul className="text-xs text-red-ink-800">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}
