import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import type { SampleField } from '../../designer/vars.js';
import { useNote } from '../../i18n-messages.js';
import { useSaveMutation } from '../../queries.js';
import { Button } from '../../routes/ui.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { FieldName } from './cells.js';
import { MASK } from './helpers.js';

/**
 * Corrects a case's sample fields (a misspelt name, a wrong street) in its panel. It used to take
 * a new import with "Update". A personal field is corrected under the rule it is seen by: once
 * shown ("Show personal data", logged), never by someone whose role does not see it, and never
 * once the case's personal data was erased; the server checks the same. Only what changed is
 * sent, and the case's history keeps the previous value of the fields that are not personal.
 */
export function SampleEdit({
  projectId,
  caseId,
  sample,
  fields,
  canSeePersonal,
  erased,
  onReveal,
  onDone,
  onCancel,
}: {
  projectId: string;
  caseId: string;
  sample: Record<string, unknown>;
  fields: SampleField[];
  /** Whether the person may see personal data (shown now, or once they ask). */
  canSeePersonal: boolean;
  /** The case's personal data was erased (a privacy request or the retention period). */
  erased: boolean;
  /** Shows the personal data, so it can be corrected; absent when it shows already. */
  onReveal?: () => void;
  onDone(): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [note, setNote] = useNote();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(sample).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)]),
    ),
  );
  const [problems, setProblems] = useState<Record<string, string>>({});
  const fieldOf = (k: string): SampleField =>
    fields.find((f) => f.name === k) ?? { name: k, label: null, type: 'text', pii: false };
  /** Why a field cannot be changed here, or null. */
  const locked = (k: string): string | null => {
    if (!fieldOf(k).pii) return null;
    if (erased) return t('cases.detail.edit.erased');
    if (!canSeePersonal) return t('cases.detail.edit.notYours');
    if (sample[k] === MASK) return t('cases.detail.edit.showFirst');
    return null;
  };
  const save = useSaveMutation({
    mutationFn: (changes: Record<string, unknown>) =>
      api(`/projects/${projectId}/cases/${caseId}`, { method: 'PATCH', body: { sample: changes } }),
    onSuccess: async () => onDone(),
    invalidate: [
      ['case', caseId],
      ['cases', projectId],
    ],
    setNote,
  });
  const submit = () => {
    const changes: Record<string, unknown> = {};
    const wrong: Record<string, string> = {};
    for (const [k, raw] of Object.entries(values)) {
      if (locked(k)) continue;
      const before = sample[k];
      const text = raw.trim();
      // A number stays a number (a filter compares it as one); an empty field is no value.
      const numeric = fieldOf(k).type === 'number' || typeof before === 'number';
      let next: unknown = text === '' ? null : text;
      if (numeric && text !== '') {
        const n = Number(text.replace(',', '.'));
        if (!Number.isFinite(n)) {
          wrong[k] = t('cases.detail.edit.notNumber');
          continue;
        }
        next = n;
      }
      if (next !== (before ?? null)) changes[k] = next;
    }
    setProblems(wrong);
    if (Object.keys(wrong).length) return;
    if (!Object.keys(changes).length) {
      onCancel();
      return;
    }
    save.mutate(changes);
  };
  const anyLocked = Object.keys(sample).some((k) => locked(k));
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="sample-edit"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-slate-700">{t('cases.detail.edit.help')}</p>
      {anyLocked && onReveal && canSeePersonal && !erased ? (
        <p className="flex flex-wrap items-center gap-2 text-slate-700">
          {t('cases.detail.edit.revealToEdit')}
          <button type="button" className={smallBtn} onClick={onReveal}>
            {t('cases.detail.reveal')}
          </button>
        </p>
      ) : null}
      <div className="grid grid-cols-[auto_1fr] items-start gap-x-4 gap-y-2">
        {Object.keys(sample).map((k) => {
          const why = locked(k);
          const inputId = `${id}-${k}`;
          const hint = why ?? problems[k];
          return (
            <div key={k} className="contents">
              <label htmlFor={inputId} className="pt-1.5 text-slate-600">
                <FieldName field={fieldOf(k)} />
              </label>
              <div className="flex flex-col gap-0.5">
                <input
                  id={inputId}
                  className={controlCls}
                  value={why ? '' : (values[k] ?? '')}
                  placeholder={why && sample[k] === MASK ? '•••' : undefined}
                  disabled={!!why}
                  inputMode={fieldOf(k).type === 'number' ? 'decimal' : undefined}
                  aria-invalid={problems[k] ? true : undefined}
                  aria-describedby={hint ? `${inputId}-hint` : undefined}
                  onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
                />
                {hint ? (
                  <span
                    id={`${inputId}-hint`}
                    className={`text-xs ${problems[k] ? 'text-red-ink-700' : 'text-slate-600'}`}
                  >
                    {hint}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-slate-600">{t('cases.detail.edit.contacts')}</p>
      <p role="alert" className="text-red-ink-700 empty:hidden">
        {note}
      </p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={save.isPending}>
          {t('cases.detail.edit.save')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
