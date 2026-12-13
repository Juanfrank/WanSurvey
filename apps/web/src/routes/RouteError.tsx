import { Link, useLocation, useParams, useRouter } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRespondentPath, loadCatalogue } from '../i18n.js';

const primary =
  'inline-flex rounded-md border border-indigo-600 bg-indigo-600 px-4 py-2 text-sm font-semibold text-on-fill hover:border-indigo-500 hover:bg-indigo-500';
const secondary =
  'inline-flex rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50';

/**
 * A page that failed while being shown (a questionnaire the designer cannot read, a page that
 * did not load after an update): said in the interface's language, in place of the page and
 * inside the application's frame, with a way on: try again, back to the project the page
 * belonged to, or home. The router's own screen ("Something went wrong!", in English, with
 * nothing to click but "Show error") is never shown.
 *
 * Loaded with the router, not when needed: it must show also when loading a page failed. So
 * it uses no component of the staff application, which respondents never download (H6).
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { pathname } = useLocation();
  const params: { projectId?: string } = useParams({ strict: false });
  const respondent = isRespondentPath(pathname);
  // A respondent's page has none of the staff words: they are loaded here then.
  const [ready, setReady] = useState(() => i18n.exists('app.routeError.title'));
  useEffect(() => {
    if (!ready) void loadCatalogue().then(() => setReady(true));
  }, [ready]);
  if (!ready) return null;
  const retry = () => {
    reset();
    void router.invalidate();
  };
  return (
    <section
      role="alert"
      aria-labelledby="route-error-title"
      className="mx-auto my-8 flex max-w-xl flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"
      data-testid="route-error"
    >
      <h1 id="route-error-title" className="text-xl font-bold">
        {t('app.routeError.title')}
      </h1>
      <p className="text-sm text-slate-700">
        {t(respondent ? 'app.routeError.bodyRespondent' : 'app.routeError.body')}
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={primary} onClick={retry}>
          {t('app.routeError.retry')}
        </button>
        {respondent ? null : params.projectId ? (
          <Link
            to="/projects/$projectId"
            params={{ projectId: params.projectId }}
            className={secondary}
            onClick={() => reset()}
          >
            {t('app.routeError.project')}
          </Link>
        ) : (
          <Link to="/" className={secondary} onClick={() => reset()}>
            {t('app.notFound.home')}
          </Link>
        )}
      </div>
      {error instanceof Error && error.message ? (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer">{t('app.routeError.details')}</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words">{error.message}</pre>
        </details>
      ) : null}
    </section>
  );
}
