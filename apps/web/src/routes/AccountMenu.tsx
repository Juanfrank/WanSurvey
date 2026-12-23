import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Me } from '../api.js';
import { LANGUAGES, setLanguage } from '../i18n.js';
import { useNote } from '../i18n-messages.js';
import { THEMES, useTheme, type ThemePref } from '../theme.js';
import { Notifications } from './Notifications.js';
import { usePasswordLogin } from '../auth-methods.js';
import { ErrorText, InfoLinks } from './ui.js';
import { ChevronDownIcon, LogoutIcon } from './icons.js';

/** Up to two initials from a person's name, or the first letter of their e-mail. */
export function initialsOf(name: string | null | undefined, email: string) {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length)
    return words
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join('');
  return (email[0] ?? '?').toUpperCase();
}

/**
 * The account pill at the top right: the person's badge (initials, name, e-mail), which opens
 * their menu (organisation and language), and, next to it, sign out. An installation that serves a
 * single organisation (SINGLE_TENANT) has no organisation to choose: the menu leaves it out.
 *
 * Under 1024 px (a tablet or a phone) it is only the avatar (the name and e-mail stay its name
 * for screen readers), and sign out moves into the menu, at its foot.
 */
export function AccountMenu({
  me,
  onSwitchTenant,
  onSignOut,
}: {
  me: Me;
  onSwitchTenant(tenantId: string): Promise<void>;
  onSignOut(): void;
}) {
  const { t, i18n } = useTranslation();
  const passwords = usePasswordLogin();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [error, setError] = useNote();
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const name = me.user.name || me.user.email;

  // Closes on a click elsewhere; Escape closes and gives focus back to the badge.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    box.current?.querySelector<HTMLElement>('select')?.focus();
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const field =
    'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800';

  return (
    <div
      ref={box}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <div className="inline-flex h-11 items-center gap-0.5 rounded-full border border-slate-200 bg-white px-1 shadow-sm max-lg:w-11 max-lg:justify-center max-sm:border-0 max-sm:bg-transparent max-sm:shadow-none">
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen(!open)}
          className="flex h-9 min-w-0 items-center gap-2 rounded-full pl-0.5 pr-2 text-left hover:bg-slate-50 aria-expanded:bg-slate-50 max-lg:h-10 max-lg:w-10 max-lg:justify-center max-lg:p-0 max-sm:hover:bg-transparent max-sm:aria-expanded:bg-transparent"
        >
          <span
            aria-hidden="true"
            className="grid h-8 w-8 flex-none place-items-center rounded-full bg-indigo-100 text-xs font-bold text-indigo-ink-600"
          >
            {initialsOf(me.user.name, me.user.email)}
          </span>
          <span className="sr-only">{t('app.accountPrefix')}</span>
          <span className="sr-only min-w-0 flex-col leading-tight lg:not-sr-only lg:flex">
            <b className="max-w-48 truncate text-[13px] text-navy">{name}</b>{' '}
            <span className="max-w-48 truncate text-[11px] text-slate-600">{me.user.email}</span>
          </span>
          <ChevronDownIcon className="h-4 w-4 text-slate-500 max-lg:hidden" />
        </button>
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-slate-200 max-lg:hidden" />
        <button
          type="button"
          aria-label={t('app.signOut')}
          title={t('app.signOut')}
          onClick={onSignOut}
          className="grid h-9 w-9 place-items-center rounded-full text-navy hover:bg-indigo-50 hover:text-indigo-ink-600 max-lg:hidden"
        >
          <LogoutIcon className="h-[18px] w-[18px]" />
        </button>
      </div>
      <div
        id={menuId}
        hidden={!open}
        data-popover=""
        className="absolute right-0 top-13 z-40 flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 text-slate-800 shadow-card"
      >
        <div className="leading-tight">
          <p className="truncate font-semibold text-navy">{name}</p>
          <p className="truncate text-xs text-slate-600">{me.user.email}</p>
        </div>
        {me.singleTenant ? null : (
          <label className="flex flex-col gap-1">
            <span className="eyebrow">{t('app.organisation')}</span>
            <select
              className={field}
              value={me.tenantId}
              onChange={(e) => {
                setError(null);
                onSwitchTenant(e.target.value).catch((err: unknown) => setError({ error: err }));
              }}
            >
              {me.tenants.map((tn) => (
                <option key={tn.id} value={tn.id}>
                  {tn.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <ErrorText>{error}</ErrorText>
        <label className="flex flex-col gap-1">
          <span className="eyebrow">{t('app.language')}</span>
          <select
            className={field}
            value={i18n.resolvedLanguage}
            onChange={(e) => void setLanguage(e.target.value)}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code} lang={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="eyebrow">{t('app.theme')}</span>
          <select
            className={field}
            value={theme}
            onChange={(e) => setTheme(e.target.value as ThemePref)}
          >
            {THEMES.map((v) => (
              <option key={v} value={v}>
                {t(`app.themes.${v}`)}
              </option>
            ))}
          </select>
        </label>
        {/* Voluntary for roles that do not require it: the same setup as at sign-in. Only with
            password sign-in on, and not to a Microsoft session: the directory applies its MFA. */}
        {me.user.totpEnabled || me.authMethod === 'sso' || !passwords ? null : (
          <Link
            to="/login/2fa/setup"
            className="touch-link text-sm font-medium text-indigo-ink-700 hover:underline"
            data-testid="enable-2fa"
          >
            {t('app.enable2fa')}
          </Link>
        )}
        {/* Where the person is signed in, and signing out elsewhere. */}
        <Link
          to="/account"
          onClick={() => setOpen(false)}
          className="touch-link text-sm font-medium text-indigo-ink-700 hover:underline"
          data-testid="account-page"
        >
          {t('account.open')}
        </Link>
        <Notifications />
        <InfoLinks className="border-t border-slate-200 pt-3" />
        {/* Under 1024 px the pill is only the avatar: sign out is here. */}
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onSignOut();
          }}
          className="flex min-h-11 items-center gap-2 rounded-md border-t border-slate-200 pt-3 text-sm font-medium text-navy hover:text-indigo-ink-600 lg:hidden"
        >
          <LogoutIcon className="h-[18px] w-[18px]" />
          {t('app.signOut')}
        </button>
      </div>
    </div>
  );
}
