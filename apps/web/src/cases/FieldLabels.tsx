import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { controlCls } from '../ui/fields.js';
import type { SampleField } from '../designer/vars.js';
import { useNote } from '../i18n-messages.js';
import { Button, Drawer } from '../routes/ui.js';
import { useConfirm } from '../ui/confirm.js';
import { useSaveMutation } from '../queries.js';

/**
 * Readable names for the sample variables (first_name → “First name”), shown in the case list
 * and the case detail with the code under them. In a side panel opened from the list's
 * "⋯ More" menu.
 */
export function FieldLabels({
  projectId,
  fields,
  onClose,
}: {
  projectId: string;
  fields: SampleField[];
  onClose(): void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const formId = useId();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [note, setNote] = useNote();
  const save = useSaveMutation({
    mutationFn: async () => {
      const changed = fields.flatMap((f) => {
        const label = draft[f.name]?.trim();
        return label !== undefined && label !== (f.label ?? '') ? [{ f, label }] : [];
      });
      for (const { f, label } of changed)
        await api(`/projects/${projectId}/sample-fields/${encodeURIComponent(f.name)}`, {
          method: 'PUT',
          body: { label: label || null },
        });
      return changed.length;
    },
    onSuccess: (n) => {
      setDraft({});
      setNote({ key: 'cases.labels.saved', vars: { count: n } });
    },
    setNote: setNote,
    // Also after a failure part-way: the names saved before it show.
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ['cases', projectId] });
      await qc.invalidateQueries({ queryKey: ['sample-fields', projectId] });
    },
  });
  // Names typed and not saved are not thrown away without asking.
  const close = async () => {
    if (
      Object.keys(draft).length &&
      !(await confirm({ message: t('cases.labels.discard'), danger: true }))
    )
      return;
    onClose();
  };
  return (
    <Drawer
      title={t('cases.labels.title')}
      onClose={close}
      footer={
        <Button type="submit" size="sm" form={formId} disabled={save.isPending}>
          {t('cases.labels.save')}
        </Button>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3 text-sm"
        data-testid="field-labels"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <p className="text-xs text-slate-600">{t('cases.labels.help')}</p>
        {/* The code beside its field; on a phone above it (one column, R6). */}
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 max-sm:grid-cols-1 max-sm:gap-y-1">
          {fields.map((f) => (
            <div key={f.name} className="contents">
              <span className="font-mono text-slate-700 max-sm:pt-2">{f.name}</span>
              <input
                aria-label={t('cases.labels.of', { name: f.name })}
                className={controlCls}
                maxLength={200}
                value={draft[f.name] ?? f.label ?? ''}
                onChange={(e) => setDraft({ ...draft, [f.name]: e.target.value })}
              />
            </div>
          ))}
        </div>
        <p role="status" aria-live="polite" className="text-slate-700">
          {note}
        </p>
      </form>
    </Drawer>
  );
}
