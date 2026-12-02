import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, ssoStartUrl, type LoginResponse } from '../api.js';
import { AuthShell, Button, ErrorText, Field } from './ui.js';
import { useNote } from '../i18n-messages.js';

import { useAuthMethods } from '../auth-methods.js';

// What the sign-in page offers: password sign-in only once the server says it is on.
export { useAuthMethods };

/**
 * Microsoft sign-in where it is the only way in: the button, and the e-mail field only when
 * the server needs it to find the organisation (from its domain; no `org` given, as an
 * invitation's link gives it).
 */
export function MicrosoftSignIn({
  intro,
  error: initial = null,
  org,
}: {
  intro: string;
  error?: string | null;
  org?: string;
}) {
  const { t } = useTranslation();
  const methods = useAuthMethods().data;
  const needsEmail = !org && (methods?.microsoftNeedsEmail ?? true);
  const [email, setEmail] = useState('');
  // Its own message (the e-mail it needs) or the page's, both in the current language.
  const [own, setError] = useNote();
  const error = own || initial;
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (email.includes('@')) return window.location.assign(ssoStartUrl(email));
        if (needsEmail) return setError({ key: 'login.microsoftNeedsEmail' });
        window.location.assign(ssoStartUrl(org ? { org } : undefined));
      }}
    >
      <ErrorText>{error}</ErrorText>
      <p className="text-sm text-slate-600">{intro}</p>
      {needsEmail ? (
        <Field
          id="email"
          label={t('login.email')}
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      ) : null}
      <Button type="submit">{t('login.microsoft')}</Button>
    </form>
  );
}

export function LoginPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ from: '/login' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useNote(
    search.sso_error
      ? {
          key: i18n.exists(`login.sso.${search.sso_error}`)
            ? `login.sso.${search.sso_error}`
            : 'login.sso.generic',
        }
      : null,
  );
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const methodsQuery = useAuthMethods();
  const methods = methodsQuery.data;
  const passwords = methods?.password === true;
  const needsEmail = methods?.microsoftNeedsEmail ?? true;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSsoUrl(null);
    try {
      const res = await api<LoginResponse>('/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      queryClient.removeQueries();
      if (res.mfaState === 'pending') await navigate({ to: '/login/2fa' });
      else if (res.mfaState === 'enroll') await navigate({ to: '/login/2fa/setup' });
      else await navigate({ to: '/' });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(
        code && i18n.exists(`login.errors.${code}`)
          ? { key: `login.errors.${code}` }
          : { key: 'login.errors.generic' },
      );
      if (err instanceof ApiError && typeof err.body.ssoStartUrl === 'string')
        setSsoUrl(ssoStartUrl(email));
    } finally {
      setBusy(false);
    }
  };

  const microsoft = () => {
    if (email.includes('@')) return window.location.assign(ssoStartUrl(email));
    if (needsEmail) return setError({ key: 'login.microsoftNeedsEmail' });
    window.location.assign(ssoStartUrl());
  };

  // Neither form until the server says which (a moment): no password form that then goes away.
  if (methodsQuery.isPending)
    return (
      <AuthShell title={t('login.title')}>
        <ErrorText>{error}</ErrorText>
      </AuthShell>
    );

  if (!passwords)
    return (
      <AuthShell title={t('login.title')}>
        <MicrosoftSignIn intro={t('login.microsoftOnly')} error={error} />
      </AuthShell>
    );

  return (
    <AuthShell title={t('login.title')}>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <ErrorText>{error}</ErrorText>
        <Field
          id="email"
          label={t('login.email')}
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          id="password"
          label={t('login.password')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button type="submit" disabled={busy}>
          {t('login.submit')}
        </Button>
        <Link to="/forgot-password" className="touch-link text-sm text-indigo-ink-700 underline">
          {t('password.forgotLink')}
        </Link>
      </form>
      <div className="my-4 flex items-center gap-3 text-sm text-slate-500">
        <span className="h-px flex-1 bg-slate-200" />
        {t('login.or')}
        <span className="h-px flex-1 bg-slate-200" />
      </div>
      {ssoUrl ? (
        <a
          href={ssoUrl}
          className="block rounded-md border border-slate-300 px-4 py-2 text-center font-medium hover:bg-slate-50"
        >
          {t('login.microsoft')}
        </a>
      ) : (
        <Button type="button" variant="secondary" className="w-full" onClick={microsoft}>
          {t('login.microsoft')}
        </Button>
      )}
    </AuthShell>
  );
}
