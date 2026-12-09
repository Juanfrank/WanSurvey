import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Note } from '../../i18n-messages.js';
import { BulkBar, Button } from '../../routes/ui.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { BulkWithdraw } from '../BulkWithdraw.js';
import type { Assignee } from '../hooks.js';

/** What the ticked cases can be done with: assign them (to a person, by rules, at random) or withdraw. */
export function BulkAssign({
  projectId,
  selected,
  setSelected,
  people,
  assign,
  byRules,
  setDistributing,
  setMessage,
}: {
  projectId: string;
  selected: Set<string>;
  setSelected: (selected: Set<string>) => void;
  people: Assignee[];
  assign: {
    mutate: (body: { caseIds: string[]; userId: string | null }) => void;
    isPending: boolean;
  };
  byRules: { mutate: (caseIds: string[]) => void; isPending: boolean };
  setDistributing: (ids: string[]) => void;
  setMessage: (note: Note) => void;
}) {
  const { t } = useTranslation();
  const [assignee, setAssignee] = useState('');
  const [how, setHow] = useState<'person' | 'rules' | 'random'>('person');
  return (
    <BulkBar
      count={selected.size}
      label={t('cases.list.selectedRegion', { count: selected.size })}
      onClear={() => setSelected(new Set())}
    >
      <span className="whitespace-nowrap font-semibold">
        {t('cases.list.selected', { count: selected.size })}
      </span>
      <label className="sr-only" htmlFor="assign-how">
        {t('cases.list.assignHow')}
      </label>
      <select
        id="assign-how"
        className={`${controlCls} h-8 w-auto max-w-[9rem] shrink-0 py-0`}
        value={how}
        onChange={(e) => setHow(e.target.value as 'person' | 'rules' | 'random')}
      >
        <option value="person">{t('cases.list.toPerson')}</option>
        <option value="rules">{t('cases.list.byRules')}</option>
        <option value="random">{t('cases.list.random')}</option>
      </select>
      {how === 'person' ? (
        <>
          <label className="sr-only" htmlFor="assign-to">
            {t('cases.list.assignSelected')}
          </label>
          <select
            id="assign-to"
            className={`${controlCls} h-8 w-auto min-w-[10.5rem] max-w-[10.5rem] shrink-0 py-0`}
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
          >
            <option value="">{t('cases.list.pickPerson')}</option>
            {people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </select>
        </>
      ) : null}
      <Button
        type="button"
        size="sm"
        className="h-8 whitespace-nowrap"
        disabled={
          how === 'random'
            ? false
            : how === 'rules'
              ? byRules.isPending
              : !assignee || assign.isPending
        }
        onClick={() =>
          how === 'random'
            ? setDistributing([...selected])
            : how === 'rules'
              ? byRules.mutate([...selected])
              : assign.mutate({ caseIds: [...selected], userId: assignee })
        }
      >
        {t('cases.list.assign')}
      </Button>
      <button
        type="button"
        className={`${smallBtn} h-8 whitespace-nowrap`}
        disabled={assign.isPending}
        onClick={() => assign.mutate({ caseIds: [...selected], userId: null })}
      >
        {t('cases.list.unassign')}
      </button>
      <BulkWithdraw
        projectId={projectId}
        ids={[...selected]}
        onDone={(m) => {
          setSelected(new Set());
          setMessage(m);
        }}
      />
    </BulkBar>
  );
}
