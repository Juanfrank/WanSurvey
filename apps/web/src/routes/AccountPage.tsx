import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { dateTime } from '../format.js';
import { useNote } from '../i18n-messages.js';
import { useSaveMutation } from '../queries.js';
import { useConfirm } from '../ui/confirm.js';
import { forgetCachedMe, useMe } from './AppLayout.js';
import { PageHeader } from './PageHeader.js';
import { Button, Card, ErrorText, Notice, QueryState } from './ui.js';

/** A session as `GET /auth/sessions` lists it (never its token). */
export interface OwnSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  method: 'password' | 'microsoft';
  device: { browser: string | null; os: string | null };
  current: boolean;
}

/**
 * The person's own account: where they are signed in, in this organisation (OWASP ASVS 5.0,
 * 7.5.2). Each session can be signed out, and all the others at once; one they do not recognise
 * is the sign to tell their administrator.
 */
export function AccountPage() {
  const { t } = useTranslation();
  const me = useMe();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [error, setError] = useNote();
  const [done, setDone] = useNote();
  const [ending, setEnding] = useState<string | null>(null);
  const sessions = useQuery({
    queryKey: ['own-sessions', me.data?.tenantId],
    queryFn: () => api<OwnSession[]>('/auth/sessions'),
    enabled: !!me.data,
  });
  const device = (s: OwnSession) =>
    t('account.sessions.device', {
      browser: s.device.browser ?? t('account.sessions.unknownBrowser'),
      os: s.device.os ?? t('account.sessions.unknownOs'),
    });

  const endOne = useSaveMutation({
    mutationFn: (s: OwnSession) => api(`/auth/sessions/${s.id}`, { method: 'DELETE' }),
    onSuccess: async (_, s) => {
      setEnding(null);
      if (s.current) {
        // This one ended: the cookies are gone, as after signing out.
        forgetCachedMe();
        await navigate({ to: '/login' });
        return;
      }
      setDone({ key: 'account.sessions.ended' });
    },
    onError: () => setEnding(null),
    setNote: setError,
    invalidate: [['own-sessions']],
  });
  const endOthers = useSaveMutation({
    mutationFn: () => api<{ revoked: number }>('/auth/sessions/revoke-others', { method: 'POST' }),
    onSuccess: (r) => setDone({ key: 'account.sessions.othersEnded', vars: { count: r.revoked } }),
    setNote: setError,
    invalidate: [['own-sessions']],
  });

  const askOne = async (s: OwnSession) => {
    const name = device(s);
    const yes = await confirm({
      title: t('account.sessions.signOutNamed', { device: name }),
      message: s.current
        ? t('account.sessions.confirmThis')
        : t('account.sessions.confirmOne', { device: name }),
      confirmLabel: t('account.sessions.signOut'),
      danger: true,
    });
    if (!yes) return;
    setError(null);
    setDone(null);
    setEnding(s.id);
    endOne.mutate(s);
  };
  const askOthers = async () => {
    const yes = await confirm({
      title: t('account.sessions.confirmOthersTitle'),
      message: t('account.sessions.confirmOthers'),
      confirmLabel: t('account.sessions.signOutOthers'),
      danger: true,
    });
    if (!yes) return;
    setError(null);
    setDone(null);
    endOthers.mutate();
  };

  const others = sessions.data?.filter((s) => !s.current).length ?? 0;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t('account.title')} />
      <Card>
        <section aria-labelledby="sessions-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 id="sessions-title" className="text-base font-semibold text-navy">
                {t('account.sessions.title')}
              </h2>
              <p className="text-sm text-slate-600">{t('account.sessions.intro')}</p>
            </div>
            <Button
              variant="secondary"
              onClick={() => void askOthers()}
              disabled={others === 0}
              busy={endOthers.isPending}
              data-testid="sign-out-others"
            >
              {t('account.sessions.signOutOthers')}
            </Button>
          </div>
          <ErrorText>{error}</ErrorText>
          <Notice>{done}</Notice>
          <QueryState query={sessions}>{null}</QueryState>
          {sessions.data ? (
            <ul className="flex flex-col divide-y divide-slate-200" data-testid="own-sessions">
              {sessions.data.map((s) => (
                <li
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                  data-current={s.current || undefined}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <p className="font-medium text-navy">
                      {device(s)}
                      {s.current ? (
                        <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-ink-800">
                          {t('account.sessions.thisOne')}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-xs text-slate-600">
                      {t(`account.sessions.${s.method}`)} ·{' '}
                      {t('account.sessions.signedIn', { when: dateTime(s.createdAt) })} ·{' '}
                      {t('account.sessions.lastSeen', { when: dateTime(s.lastSeenAt) })}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void askOne(s)}
                    busy={ending === s.id}
                    aria-label={t('account.sessions.signOutNamed', { device: device(s) })}
                  >
                    {t('account.sessions.signOut')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {sessions.data && others === 0 ? (
            <p className="text-sm text-slate-600">{t('account.sessions.none')}</p>
          ) : null}
        </section>
      </Card>
    </div>
  );
}
