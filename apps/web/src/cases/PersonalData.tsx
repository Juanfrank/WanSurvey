import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { controlCls, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import { useNote } from '../i18n-messages.js';
import { ErrorText } from '../routes/ui.js';
import { dayPlain } from '../format.js';
import { useSaveMutation } from '../queries.js';

/** Saves an access request's answer as a JSON file. */
export function saveJson(data: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * A data subject's requests for one case (H3): download what is held about them, or erase
 * their personal data. Both are recorded in the audit log. Someone who may see every project
 * and the registry can also ask for everything the organisation holds under one phone or e-mail
 * (every case, the no-contact list, the participation history): a person rarely has one case.
 */
export function PersonalData({
  projectId,
  caseId,
  externalId,
  anonymisedAt,
}: {
  projectId: string;
  caseId: string;
  externalId: string;
  anonymisedAt: string | null;
}) {
  const { t } = useTranslation();
  const pii = useCan('pii.view', projectId);
  const all = useCan('cases.read_all', projectId);
  const edit = useCan('cases.edit', projectId);
  const canSee = pii && all;
  const canErase = pii && edit;
  // Organisation-wide: every project and the registry are searched.
  const piiAll = useCan('pii.view', null);
  const casesAll = useCan('cases.read_all', null);
  const registryAll = useCan('registry.read', null);
  const canSearchAll = piiAll && casesAll && registryAll;
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');
  const [searching, setSearching] = useState(false);
  const [contact, setContact] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useNote();
  const [done, setDone] = useNote();
  const download = useSaveMutation({
    mutationFn: () => api(`/projects/${projectId}/cases/${caseId}/subject-data`),
    onSuccess: (data) => saveJson(data, `datos-${externalId}.json`),
    setNote: setError,
  });
  const searchAll = useSaveMutation({
    mutationFn: () =>
      api<{ cases: unknown[] }>('/privacy/subject-request', {
        method: 'POST',
        body: { value: contact, note: reference },
      }),
    onSuccess: (data) => {
      saveJson(data, 'datos-organizacion.json');
      setSearching(false);
      setDone({ key: 'cases.privacy.allDone', vars: { count: data.cases.length } });
    },
    setNote: setError,
  });
  const erase = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/cases/${caseId}/erase`, { method: 'POST', body: { note } }),
    onSuccess: async () => {
      setConfirming(false);
      setDone({ key: 'cases.privacy.erased' });
    },
    invalidate: [['case', caseId]],
    setNote: setError,
  });
  if (!canSee && !canErase) return null;
  return (
    <section
      aria-labelledby="cd-privacy"
      className="flex flex-col gap-2"
      data-testid="personal-data"
    >
      <h3 id="cd-privacy" className="font-semibold">
        {t('cases.privacy.title')}
      </h3>
      {anonymisedAt ? (
        <p className="text-slate-600">
          {t('cases.privacy.anonymised', {
            date: dayPlain(anonymisedAt),
          })}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canSee ? (
          <button type="button" className={smallBtn} onClick={() => download.mutate()}>
            {t('cases.privacy.download')}
          </button>
        ) : null}
        {canSearchAll && !searching ? (
          <button type="button" className={smallBtn} onClick={() => setSearching(true)}>
            {t('cases.privacy.all')}
          </button>
        ) : null}
        {canErase && !anonymisedAt && !confirming ? (
          <button type="button" className={smallBtn} onClick={() => setConfirming(true)}>
            {t('cases.privacy.erase')}
          </button>
        ) : null}
      </div>
      {confirming ? (
        <form
          className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            erase.mutate();
          }}
        >
          <p>{t('cases.privacy.eraseHelp')}</p>
          <label className="flex flex-col gap-1">
            {t('cases.privacy.note')}
            <input
              className={controlCls}
              value={note}
              required
              minLength={3}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded-md bg-red-700 px-3 py-1.5 font-medium text-on-fill hover:bg-red-800"
              disabled={erase.isPending}
            >
              {t('cases.privacy.confirm')}
            </button>
            <button type="button" className={smallBtn} onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : null}
      {searching ? (
        <form
          className="flex flex-col gap-2 rounded-md border border-slate-200 p-3"
          data-testid="subject-request"
          onSubmit={(e) => {
            e.preventDefault();
            searchAll.mutate();
          }}
        >
          <p>{t('cases.privacy.allHelp')}</p>
          <label className="flex flex-col gap-1">
            {t('cases.privacy.allContact')}
            <input
              className={controlCls}
              value={contact}
              required
              minLength={3}
              autoComplete="off"
              onChange={(e) => setContact(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            {t('cases.privacy.note')}
            <input
              className={controlCls}
              value={reference}
              required
              minLength={3}
              onChange={(e) => setReference(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <button type="submit" className={smallBtn} disabled={searchAll.isPending}>
              {t('cases.privacy.allSubmit')}
            </button>
            <button type="button" className={smallBtn} onClick={() => setSearching(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : null}
      <p role="status" aria-live="polite">
        {done}
      </p>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}
