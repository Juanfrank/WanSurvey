import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { MicrosoftSignIn, useAuthMethods } from './LoginPage.js';
import { AuthShell, Button, ErrorText, Field } from './ui.js';
import { useNote } from '../i18n-messages.js';

/** As the server requires (`MIN_PASSWORD_LENGTH`). */
const MIN = 10;

const fromAddress = (name: string) => new URLSearchParams(window.location.search).get(name);
const tokenFromAddress = () => fromAddress('token') ?? '';

/**
 * With password sign-in off: no password to set or reset, only the Microsoft button. An
 * invitation is accepted by signing in to the organisation that sent it (`?org=` in its link).
 */
function MicrosoftOnly({ title, invitation = false }: { title: string; invitation?: boolean }) {
  const { t } = useTranslation();
  const org = (invitation && fromAddress('org')) || undefined;
  return (
    <AuthShell title={title}>
      <MicrosoftSignIn
        intro={invitation ? t('password.acceptMicrosoft') : t('login.passwordOff')}
        org={org}
      />
    </AuthShell>
  );
}

/**
 * A new password from an e-mailed link: accepting an invitation (`/accept-invitation`), or
 * after a forgotten password (`/reset-password`). The link's token is the credential.
 */
function TokenPasswordPage({ kind }: { kind: 'accept' | 'reset' }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useNote();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // Someone who already has an account confirms with it: one field, no rules shown. The link of
  // an invitation to an existing account says so (`existing=1`): a wrong password uses it up.
  const [existing, setExisting] = useState(kind === 'accept' && fromAddress('existing') === '1');
  const passwords = useAuthMethods().data?.password === true;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < MIN) return setError({ key: 'password.tooShort', vars: { min: MIN } });
    if (!existing && password !== repeat) return setError({ key: 'password.mismatch' });
    setBusy(true);
    try {
      await api(kind === 'accept' ? '/auth/invitations/accept' : '/auth/password/reset', {
        method: 'POST',
        body: { token: tokenFromAddress(), password },
      });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') {
        setExisting(true);
        setError({ key: 'password.wrongPassword' });
      } else if (err instanceof ApiError && err.code === 'PASSWORD_BY_EMAIL') {
        setError({ key: 'password.resetFirst' });
      } else if (err instanceof ApiError && err.code === 'ACCOUNT_LOCKED') {
        setError({ key: 'login.errors.ACCOUNT_LOCKED' });
      } else
        setError(
          err instanceof ApiError && err.status === 400
            ? { key: 'password.badLink' }
            : { key: 'password.generic' },
        );
    } finally {
      setBusy(false);
    }
  };

  const title = kind === 'accept' ? t('password.acceptTitle') : t('password.resetTitle');
  if (!passwords) return <MicrosoftOnly title={title} invitation={kind === 'accept'} />;
  if (done)
    return (
      <AuthShell title={title}>
        <p role="status" className="mb-4">
          {kind === 'accept' ? t('password.acceptDone') : t('password.resetDone')}
        </p>
        <Link to="/login" className="touch-link font-semibold text-indigo-ink-700 underline">
          {t('password.toLogin')}
        </Link>
      </AuthShell>
    );
  return (
    <AuthShell title={title}>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {kind === 'accept' ? (
          <p className="text-sm text-slate-600">
            {existing ? t('password.acceptExistingHelp') : t('password.acceptHelp')}
          </p>
        ) : null}
        <ErrorText>{error}</ErrorText>
        <div>
          <Field
            id="new-password"
            label={t('password.password')}
            type="password"
            autoComplete={existing ? 'current-password' : 'new-password'}
            required
            value={password}
            aria-describedby="password-rules"
            onChange={(e) => setPassword(e.target.value)}
          />
          <p id="password-rules" className="mt-1 text-xs text-slate-600">
            {t('password.rules', { min: MIN })}
          </p>
        </div>
        {!existing ? (
          <Field
            id="repeat-password"
            label={t('password.repeat')}
            type="password"
            autoComplete="new-password"
            required
            value={repeat}
            onChange={(e) => setRepeat(e.target.value)}
          />
        ) : null}
        <Button type="submit" disabled={busy}>
          {kind === 'accept' ? t('password.acceptSave') : t('password.resetSave')}
        </Button>
      </form>
    </AuthShell>
  );
}

export const AcceptInvitationPage = () => <TokenPasswordPage kind="accept" />;
export const ResetPasswordPage = () => <TokenPasswordPage kind="reset" />;

/** Asks for a reset link; the answer is the same whether or not the e-mail has an account. */
export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useNote();
  const [busy, setBusy] = useState(false);
  const passwords = useAuthMethods().data?.password === true;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api('/auth/password/forgot', { method: 'POST', body: { email: email.trim() } });
      setSent(true);
    } catch {
      setError({ key: 'password.generic' });
    } finally {
      setBusy(false);
    }
  };
  if (!passwords) return <MicrosoftOnly title={t('password.forgotTitle')} />;
  return (
    <AuthShell title={t('password.forgotTitle')}>
      {sent ? (
        <p role="status" className="mb-4">
          {t('password.forgotSent')}
        </p>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <p className="text-sm text-slate-600">{t('password.forgotHelp')}</p>
          <ErrorText>{error}</ErrorText>
          <Field
            id="forgot-email"
            label={t('login.email')}
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" disabled={busy || !email.includes('@')}>
            {t('password.forgotSend')}
          </Button>
        </form>
      )}
      <Link
        to="/login"
        className="touch-link mt-4 inline-block text-sm text-indigo-ink-700 underline pointer-coarse:inline-flex"
      >
        {t('password.toLogin')}
      </Link>
    </AuthShell>
  );
}
