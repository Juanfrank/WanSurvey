import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { saveJson } from '../cases/PersonalData.js';
import { dayPlain } from '../format.js';
import { useNote } from '../i18n-messages.js';
import { useSaveMutation } from '../queries.js';
import { Button, Card, ErrorText, PageHeader } from '../routes/ui.js';
import { controlCls } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';

interface Found {
  projectId: string;
  projectName: string;
  caseId: string;
  case: { externalId: string; status: string; anonymisedAt: string | null };
}
interface Answer {
  cases: Found[];
  noContact: unknown[];
  participations: unknown[];
  suppressions: unknown[];
}

/**
 * A data subject's request across the organisation (H3), from Administration: everything held
 * under one phone or e-mail, downloaded as one file, and the cases found, each a link to its
 * panel, where its personal data is erased. The request used to be found only inside a case.
 * The server asks for the same as this page: personal data, every case and the registry, in the
 * whole organisation.
 */
export function PrivacyRequestsPage() {
  const { t } = useTranslation();
  const id = useId();
  const pii = useCan('pii.view', null);
  const allCases = useCan('cases.read_all', null);
  const registry = useCan('registry.read', null);
  const allowed = pii && allCases && registry;
  const [contact, setContact] = useState('');
  const [reference, setReference] = useState('');
  const [found, setFound] = useState<Answer | null>(null);
  const [error, setError] = useNote();
  const search = useSaveMutation({
    mutationFn: () =>
      api<Answer>('/privacy/subject-request', {
        method: 'POST',
        body: { value: contact, note: reference },
      }),
    onSuccess: (data) => {
      saveJson(data, 'datos-organizacion.json');
      setFound(data);
    },
    setNote: setError,
  });
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('admin.privacy')} />
      <Card>
        <div className="flex max-w-2xl flex-col gap-3 text-sm">
          <p>{t('admin.privacyPage.intro')}</p>
          {!allowed ? (
            <p className="rounded-md bg-amber-50 px-3 py-2" data-testid="privacy-not-allowed">
              {t('admin.privacyPage.notAllowed')}
            </p>
          ) : (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                setFound(null);
                search.mutate();
              }}
            >
              <div className="flex flex-col gap-1">
                <label className="font-medium" htmlFor={`${id}-contact`}>
                  {t('cases.privacy.allContact')}
                </label>
                <input
                  id={`${id}-contact`}
                  className={controlCls}
                  value={contact}
                  required
                  minLength={3}
                  autoComplete="off"
                  aria-describedby={`${id}-contact-hint`}
                  onChange={(e) => setContact(e.target.value)}
                />
                <span id={`${id}-contact-hint`} className="text-xs text-slate-600">
                  {t('admin.privacyPage.contactHint')}
                </span>
              </div>
              <label className="flex flex-col gap-1" htmlFor={`${id}-ref`}>
                <span className="font-medium">{t('cases.privacy.note')}</span>
                <input
                  id={`${id}-ref`}
                  className={controlCls}
                  value={reference}
                  required
                  minLength={3}
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>
              <div>
                <Button type="submit" busy={search.isPending}>
                  {t('cases.privacy.allSubmit')}
                </Button>
              </div>
            </form>
          )}
          <ErrorText>{error}</ErrorText>
        </div>
      </Card>
      {found ? (
        <Card>
          <section aria-labelledby={`${id}-found`} className="flex flex-col gap-2 text-sm">
            <h2 id={`${id}-found`} className="font-semibold">
              {t('admin.privacyPage.found', { count: found.cases.length })}
            </h2>
            <p role="status">
              {t('admin.privacyPage.alsoFound', {
                noContact: found.noContact.length,
                participations: found.participations.length,
                suppressions: found.suppressions.length,
              })}
            </p>
            {found.cases.length ? (
              <>
                <p>{t('admin.privacyPage.eraseHow')}</p>
                <ul className="flex flex-col gap-1" data-testid="privacy-cases">
                  {found.cases.map((c) => (
                    <li key={c.caseId}>
                      <Link
                        to="/projects/$projectId"
                        params={{ projectId: c.projectId }}
                        search={{ tab: 'cases', case: c.caseId }}
                        className="text-indigo-ink-700 underline"
                      >
                        {t('admin.privacyPage.caseIn', {
                          id: c.case.externalId,
                          project: c.projectName,
                        })}
                      </Link>
                      {c.case.anonymisedAt
                        ? ` · ${t('cases.privacy.anonymised', { date: dayPlain(c.case.anonymisedAt) })}`
                        : ''}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
        </Card>
      ) : null}
    </div>
  );
}
