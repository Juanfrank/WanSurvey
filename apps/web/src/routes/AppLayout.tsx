import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, nextRouteFor, switchTenant as openTenant, type Me } from '../api.js';
import { TermsGate } from './TermsGate.js';
import { AccountMenu } from './AccountMenu.js';
import { HeaderBarContext, HeaderSlotContext } from './PageHeader.js';
import { adminMenuGroups } from '../admin/sections.js';
import {
  BuildingIcon,
  CardIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClipboardIcon,
  CloseIcon,
  CogIcon,
  FolderIcon,
  HistoryIcon,
  HomeIcon,
  KeyIcon,
  LinkIcon,
  MenuIcon,
  ShieldIcon,
  TeamIcon,
  UsersIcon,
} from './icons.js';

/** Each administration page's icon in the side panel. */
const ADMIN_ICONS: Record<string, (p: { className?: string }) => ReactNode> = {
  users: UsersIcon,
  teams: TeamIcon,
  roles: ShieldIcon,
  organisation: BuildingIcon,
  peopleRegistry: CardIcon,
  audit: HistoryIcon,
  apiKeys: KeyIcon,
  webhooks: LinkIcon,
};

/** Which of the panel's sections the person opened or closed (kept on the device). */
const SECTIONS_KEY = 'ws.nav.sections';
function readSections(): Record<string, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}
import { LogoMark, LogoName, OrgLogoImage, WithWanSurvey } from './Logo.js';
import { appLogoPlace } from '@wansurvey/schema';
import { setOrgTheme } from '../org-theme.js';
import { setFormatLocale } from '../format.js';
import { useMedia, useStoredFlag } from './SideDrawer.js';
import { confirmSignOut } from '../device/leave.js';
import { sweepClosedProjects } from '../interview/device.js';
import { setDeviceUser } from '../interview/store.js';
import { cachedMe, forgetMe, keepMe, OfflineTooLong } from '../device/offline-session.js';
import { DeviceRevoked, OfflineTooLongPage, useDeviceGuard } from '../device/revoked.js';

/**
 * The signed-in person. The last answer is kept on the device so the app still opens with no
 * connection (offline interviewing), for a limited time (`device/offline-session.ts`); the
 * server decides again as soon as it is reachable.
 */
export function useMe(options: { probe?: boolean } = {}) {
  return useQuery({
    queryKey: ['me'],
    // A probe only asks whether there is a session (the public pages): once, without retries, and
    // without asking again each time a component mounts, which after an error (no session) would
    // make the page unmount and mount in a loop: a refetch with no data is "pending" again.
    ...(options.probe
      ? {
          retry: false,
          retryOnMount: false,
          refetchOnMount: false,
          refetchOnWindowFocus: false,
          staleTime: 30_000,
        }
      : {}),
    queryFn: async () => {
      try {
        const me = await api<Me>('/auth/me');
        // Before the second factor the answer is a bare one (no person, no roles): not kept.
        if (me.mfaState === 'ok') {
          keepMe(me);
          // Whose offline data the pages open (each person has their own on the device).
          setDeviceUser(me.user.id);
        }
        return me;
      } catch (e) {
        // The session has ended (expired, revoked, signed out elsewhere): the copy kept for working
        // offline goes too, so the next person at this device does not find this one's details.
        if (e instanceof ApiError && e.status === 401) forgetCachedMe();
        // Older than the limit: throws OfflineTooLong, and the app asks for a sign-in.
        const cached = !(e instanceof ApiError) ? cachedMe() : null;
        if (cached) {
          setDeviceUser(cached.user.id);
          return cached;
        }
        throw e;
      }
    },
  });
}

export function forgetCachedMe() {
  forgetMe();
  setDeviceUser(null);
}

/** Signed-in area: organisation switcher, language, sign out. Sends people where their session needs them. */
export function AppLayout() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const me = useMe();
  // Where pages put their title (PageHeader), beside the account menu.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // On a phone the navigation is a drawer opened by ☰ in the top bar.
  const phone = useMedia(PHONE);
  const narrow = useMedia('(max-width: 899.98px)');
  const [navOpen, setNavOpen] = useState(false);
  const burger = useRef<HTMLButtonElement>(null);
  const navId = useId();
  // Going to another page, or leaving the phone's width, closes it.
  useEffect(() => setNavOpen(false), [location.pathname, phone]);

  useEffect(() => {
    // A Microsoft session without proof of MFA, of a role that needs it: the sign-in page says why.
    if (me.error instanceof ApiError && me.error.status === 401)
      void navigate({
        to: '/login',
        search: me.error.code === 'SSO_MFA_REQUIRED' ? { sso_error: 'mfa_required' } : {},
      });
    if (me.data) {
      const target = nextRouteFor(me.data);
      if (target && target !== location.pathname) void navigate({ to: target });
      if (!target && location.pathname === '/waiting') void navigate({ to: '/' });
    }
  }, [me.data, me.error, location.pathname, navigate]);

  // The organisation's regional format of dates and numbers, before any page renders one.
  if (me.data) setFormatLocale(me.data.formatLocale);
  // Whose offline data the pages open, before any of them renders (each person has their own).
  if (me.data?.mfaState === 'ok') setDeviceUser(me.data.user.id);

  // A project closed while this device held some of its work: sent, then cleared (once per
  // organisation opened, and when the connection comes back).
  // A device marked lost or revoked deletes its offline data and signs out (M10).
  const revoked = useDeviceGuard(me.data?.mfaState === 'ok' ? me.data.user.id : null);
  const ready = me.data?.access.state === 'ok' ? me.data.tenantId : null;
  useEffect(() => {
    // Not on a device being wiped: the sweep would open its database again.
    if (!ready || revoked) return;
    const sweep = () => void sweepClosedProjects();
    sweep();
    window.addEventListener('online', sweep);
    return () => window.removeEventListener('online', sweep);
  }, [ready, revoked]);

  // The organisation's default theme and accent, for people who have not chosen their own.
  const theme = me.data?.theme;
  useEffect(() => {
    if (theme) setOrgTheme(theme);
  }, [theme]);

  const switchTenant = async (tenantId: string) => {
    if (await openTenant(tenantId)) await queryClient.invalidateQueries();
  };
  const endSession = async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    forgetCachedMe();
    setFormatLocale(null);
    queryClient.clear();
    await navigate({ to: '/login' });
  };
  const logout = async () => {
    // What stays on this device (unsent interviews, downloaded cases) is said first.
    if (!(await confirmSignOut())) return;
    await endSession();
  };

  if (me.error instanceof OfflineTooLong)
    return <OfflineTooLongPage days={me.error.days} onRetry={() => void me.refetch()} />;
  // Before the second factor the server tells nothing about the person or their organisations:
  // nothing to draw, only the move to the code step (above).
  if (!me.data || me.data.mfaState !== 'ok')
    return <main className="p-8 text-slate-500" aria-busy="true" />;
  if (revoked) return <DeviceRevoked userId={me.data.user.id} onDone={() => void endSession()} />;
  const waiting = me.data.access.state === 'no_role';
  // The phone's one bar (☰, title, actions, avatar); waiting for a role, there is no navigation
  // and the logo keeps its own band.
  const bar = phone && !waiting;
  // Waiting, below 900 px the avatar sits in the logo's band, the one bar there is (R3), and
  // not on a row of its own under it.
  const accountInBand = waiting && narrow;
  const account = (
    <AccountMenu
      me={me.data}
      onSwitchTenant={(id) => void switchTenant(id)}
      onSignOut={() => void logout()}
    />
  );
  // Nobody works before accepting the current terms of use and confidentiality undertaking
  // (an answer cached by an older version of the app carries no terms: it does not block).
  // A person with no role yet sees the waiting page first: they accept when they can work.
  if (!waiting && me.data.terms && !me.data.terms.accepted)
    return <TermsGate version={me.data.terms.version} onSignOut={() => void logout()} />;

  return (
    <div className="min-h-screen min-[900px]:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
      >
        {t('app.skip')}
      </a>
      <SidePanel
        waiting={waiting}
        account={accountInBand ? account : undefined}
        drawer={bar ? { id: navId, open: navOpen, onClose: () => setNavOpen(false), burger } : null}
      />
      <main
        id="main"
        // While the phone's navigation is open, the page behind it is out of reach.
        inert={bar && navOpen ? true : undefined}
        className="min-w-0 flex-1 px-4 py-4 min-[900px]:py-5 min-[900px]:pl-[calc(var(--pane-left,0px)+2rem)] min-[900px]:pr-[calc(var(--pane-right,0px)+2rem)]"
      >
        {/* Up to 1600 px: wide screens are used; on very wide ones lines do not drift apart. */}
        <div className="mx-auto flex max-w-[100rem] flex-col">
          {/* One row: the page's title or breadcrumb (a PageHeader, moved here) on the left and
              the account on the right. Side by side in a flex row, never laid over each other:
              laid over the page's first line, the account covered the interview timer, the
              case header and long titles. */}
          {/* On a phone it is the app's one bar (about 56 px, in the side panel's colours): ☰
              (the navigation, in a drawer), the title, the page's icons and the avatar. */}
          <div
            className={`mb-4 flex items-center justify-between gap-x-4 gap-y-2 ${
              bar
                ? '-mx-4 -mt-4 min-h-14 gap-x-1 bg-navy-fill py-1.5 pl-1 pr-2 text-sidebar-fg'
                : ''
            }`}
            data-topbar={bar ? '' : undefined}
          >
            {bar ? (
              <button
                ref={burger}
                type="button"
                aria-expanded={navOpen}
                aria-controls={navId}
                aria-label={t('app.openNav')}
                title={t('app.openNav')}
                onClick={() => setNavOpen(true)}
                className="no-print grid h-11 w-11 flex-none place-items-center rounded-full hover:bg-sidebar-fg/10"
                data-testid="nav-burger"
              >
                <MenuIcon className="h-6 w-6" />
              </button>
            ) : null}
            <div ref={setSlot} className="min-w-0 flex-1" data-testid="page-header-slot" />
            {accountInBand ? null : <div className="no-print flex-none">{account}</div>}
          </div>
          <HeaderSlotContext.Provider value={slot}>
            <HeaderBarContext.Provider value={bar}>
              <Outlet />
            </HeaderBarContext.Provider>
          </HeaderSlotContext.Provider>
        </div>
      </main>
    </div>
  );
}

/** Wide screens with no saved choice start compact on small laptops and tablets. */
const COMPACT_UP_TO = '(max-width: 1180px)';
/** A phone: the top row is one bar and the navigation a drawer. */
const PHONE = '(max-width: 639.98px)';

/** The phone's navigation drawer: its id (for ☰'s aria-controls), state and the ☰ button. */
interface NavDrawer {
  id: string;
  open: boolean;
  onClose(): void;
  burger: RefObject<HTMLButtonElement | null>;
}

/**
 * The navy side panel. On wide screens it is pinned open (296 px) or compact (a 72 px rail of
 * icons that opens over the content while the pointer or keyboard focus is on it); the burger
 * switches between the two and the choice is remembered. Below 900 px it is a top bar with
 * the pages as pill tabs; below 640 px (a phone, `drawer`) it is a drawer from the left, opened by
 * ☰ in the top bar, with the same links as the open panel: the focus stays in it, Escape, ×, a
 * click beside it or following a link close it, and the focus goes back to ☰.
 */
function SidePanel({
  waiting,
  drawer,
  account,
}: {
  waiting: boolean;
  drawer: NavDrawer | null;
  /** The account (avatar), at the end of the logo's row: the top bar of a narrow screen. */
  account?: ReactNode;
}) {
  const { t } = useTranslation();
  const me = useMe();
  const admin = adminMenuGroups(me.data?.permissions);
  const { pathname } = useLocation();
  // The organisation's logo, and where WanSurvey's goes: beside it (main) or small at the foot,
  // with the organisation's logo or name at the top (sub).
  const orgLogo = me.data?.orgLogo ?? null;
  const orgName = me.data?.tenants.find((x) => x.id === me.data.tenantId)?.name ?? '';
  const place = orgLogo || orgName ? appLogoPlace(me.data?.theme, !!me.data?.singleTenant) : 'main';
  const projects = useQuery({
    queryKey: ['projects', me.data?.tenantId],
    queryFn: () => api<{ id: string; name: string; status: string }[]>('/projects'),
    enabled: !!me.data && !waiting,
  });
  const wide = useMedia('(min-width: 900px)');
  const panel = useRef<HTMLDivElement>(null);
  const open = !!drawer?.open;
  // The drawer: the focus goes into it (its first link) and back to ☰ when it closes, unless
  // a link was followed (the new page then has it).
  const burger = drawer?.burger;
  const followed = useRef(false);
  useEffect(() => {
    if (!open) return;
    followed.current = false;
    (
      panel.current?.querySelector<HTMLElement>('nav a') ?? panel.current?.querySelector('button')
    )?.focus();
    const back = burger?.current;
    return () => {
      if (!followed.current) back?.focus();
    };
  }, [open, burger]);
  const small = useMedia(COMPACT_UP_TO);
  const [compact, setCompact] = useStoredFlag('ws.sidebar.compact', small);
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const isCompact = wide && compact;
  const rail = isCompact && !over && !focused;
  // The width the panel keeps for itself, so side panes can sit right against it.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      '--side-w',
      !wide ? '0px' : isCompact ? '72px' : '296px',
    );
  }, [wide, isCompact]);

  // With the panel open, a section's pages are listed under it: the section itself is marked
  // only on its own page, and in a lighter way while one of its pages is open. The phone's
  // drawer is the open panel.
  const nested = (wide && !rail) || !!drawer;
  const link = (to: string, label: string, icon: ReactNode, exact = false) => {
    const within = to !== '/' && pathname.startsWith(to) && pathname !== to;
    return (
      <Link
        to={to}
        activeOptions={exact || (nested && to !== '/') ? { exact: true } : undefined}
        title={rail ? label : undefined}
        className={`flex flex-none items-center gap-3 text-sm font-medium text-sidebar transition-colors hover:bg-sidebar-fg/15 hover:text-sidebar-fg [&.active]:border-accent [&.active]:bg-accent [&.active]:font-semibold [&.active]:text-on-accent [&.active]:hover:brightness-110 ${
          drawer
            ? 'min-h-11 rounded-lg px-3.5 py-2.5'
            : 'rounded-full border border-sidebar-fg/20 px-3.5 py-1.5 min-[900px]:rounded-lg min-[900px]:border-0 min-[900px]:py-2.5'
        } ${
          rail
            ? 'min-[900px]:h-10 min-[900px]:w-10 min-[900px]:justify-center min-[900px]:px-0'
            : ''
        } ${nested && within ? 'font-semibold text-sidebar-fg' : ''}`}
      >
        <span className={drawer ? 'inline' : 'hidden min-[900px]:inline'}>{icon}</span>
        <span className={rail ? 'sr-only' : 'truncate'}>{label}</span>
      </Link>
    );
  };
  // A page under a section: its icon and name; on hover a clear lighter band, and the open one
  // also marked by a white line on its left (not by the band alone, which hover also shows).
  const subCls = `flex min-w-0 items-center gap-2 rounded-md px-2.5 ${drawer ? 'py-2.5' : 'py-1.5'} text-sm text-sidebar transition-colors hover:bg-sidebar-fg/15 hover:text-sidebar-fg [&.active]:bg-sidebar-fg/20 [&.active]:font-semibold [&.active]:text-sidebar-fg [&.active]:shadow-[inset_2px_0_0_var(--color-sidebar-fg)]`;
  const subIcon = 'h-4 w-4 opacity-80';
  // Sections (Projects, Administration) open or closed: as the person left them, else open only
  // while one of their pages is shown.
  const [sectionsOpen, setSectionsOpen] = useState(readSections);
  const sectionOpen = (key: string, base: string) => sectionsOpen[key] ?? pathname.startsWith(base);
  const toggleSection = (key: string, base: string) => {
    const next = { ...sectionsOpen, [key]: !sectionOpen(key, base) };
    setSectionsOpen(next);
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify(next));
    } catch {
      // No storage: it holds for this visit.
    }
  };
  /** The section's link with, when its pages are listed, a button that shows or hides them. */
  const sectionRow = (key: string, base: string, label: string, row: ReactNode, listId: string) =>
    nested ? (
      <div className="flex items-center gap-1">
        <div className="flex min-w-0 flex-1 flex-col">{row}</div>
        <button
          type="button"
          aria-expanded={sectionOpen(key, base)}
          aria-controls={listId}
          aria-label={t(sectionOpen(key, base) ? 'app.hideSection' : 'app.showSection', {
            section: label,
          })}
          title={t(sectionOpen(key, base) ? 'app.hideSection' : 'app.showSection', {
            section: label,
          })}
          onClick={() => toggleSection(key, base)}
          className={`grid flex-none place-items-center rounded-lg text-sidebar transition-colors hover:bg-sidebar-fg/15 hover:text-sidebar-fg ${drawer ? 'h-11 w-11' : 'h-9 w-9'}`}
          data-testid={`nav-toggle-${key}`}
        >
          <ChevronDownIcon
            className={`h-4 w-4 transition-transform ${sectionOpen(key, base) ? '' : '-rotate-90'}`}
          />
        </button>
      </div>
    ) : (
      row
    );
  const shownProjects = (projects.data ?? []).filter((p) => p.status !== 'archived');
  const MAX_PROJECTS = 8;

  // The phone's drawer: Tab and Shift+Tab go round inside it; Escape closes it.
  const onDrawerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!drawer) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      drawer.onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const all = [
      ...e.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
    ].filter((el) => el.offsetParent !== null);
    const first = all[0];
    const last = all[all.length - 1];
    if (!first || !last) return;
    const at = document.activeElement as HTMLElement | null;
    if (!at || !all.includes(at)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && at === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <header
      className={
        drawer
          ? // Closed, it takes no room at all; open, it covers the page with a dimmed backdrop.
            `no-print ${open ? 'fixed inset-0 z-50' : 'hidden'}`
          : `no-print relative z-30 flex-none bg-navy-fill text-sidebar-fg min-[900px]:transition-[width] min-[900px]:duration-200 ${
              isCompact ? 'min-[900px]:w-18' : 'min-[900px]:w-74'
            }`
      }
      onMouseEnter={drawer ? undefined : () => setOver(true)}
      onMouseLeave={drawer ? undefined : () => setOver(false)}
      onFocus={drawer ? undefined : (e) => setFocused(e.target.matches(':focus-visible'))}
      onBlur={
        drawer
          ? undefined
          : (e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
            }
      }
    >
      {drawer ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-slate-900/50"
          onClick={drawer.onClose}
          data-testid="nav-backdrop"
        />
      ) : null}
      <div
        ref={panel}
        {...(drawer
          ? {
              id: drawer.id,
              role: 'dialog',
              'aria-modal': true,
              'aria-label': t('app.mainNav'),
              onKeyDown: onDrawerKey,
              // Following a link closes the drawer (also to the page already open).
              onClick: (e: MouseEvent) => {
                if (!(e.target as HTMLElement).closest('a')) return;
                followed.current = true;
                drawer.onClose();
              },
            }
          : {})}
        className={
          drawer
            ? 'nav-scroll relative flex h-full w-80 max-w-[85vw] flex-col gap-4 overflow-y-auto overscroll-contain bg-navy-fill px-4 py-3 text-sidebar-fg shadow-card'
            : // Wide: the logo at the top and the foot stay; only the list of pages scrolls.
              `flex flex-col gap-3 bg-navy-fill px-4 py-3 dark:border-slate-200 dark:min-[900px]:border-r min-[900px]:sticky min-[900px]:top-0 min-[900px]:h-screen min-[900px]:gap-4 min-[900px]:overflow-hidden min-[900px]:py-6 min-[900px]:transition-[width] min-[900px]:duration-200 ${
                rail
                  ? 'min-[900px]:w-18 min-[900px]:items-center min-[900px]:px-4'
                  : 'min-[900px]:w-74'
              } ${isCompact && !rail ? 'min-[900px]:shadow-card' : ''}`
        }
      >
        <div className={`flex items-center gap-2 ${rail ? 'min-[900px]:flex-col' : ''}`}>
          {/* Named by its own text (WanSurvey, the organisation's logo or name, visible or
              sr-only): no aria-label that could differ from what is shown while the panel's
              width animates. */}
          <Link
            to="/"
            className={`flex min-w-0 flex-1 items-center gap-2.5 px-1 min-[900px]:px-3 ${
              rail ? 'min-[900px]:flex-none min-[900px]:px-0' : ''
            }`}
            data-testid="side-logo"
            data-place={place}
          >
            {place === 'sub' ? (
              orgLogo ? (
                <OrgLogoImage
                  logo={orgLogo}
                  className={`h-9 min-[900px]:h-11 ${rail ? 'min-[900px]:h-10 min-[900px]:w-10' : 'max-w-[14rem]'}`}
                />
              ) : (
                <>
                  <span
                    aria-hidden="true"
                    className={`hidden h-9 w-9 flex-none place-items-center rounded-lg bg-accent text-base font-semibold text-on-accent ${rail ? 'min-[900px]:grid' : ''}`}
                  >
                    {orgName.slice(0, 1).toUpperCase()}
                  </span>
                  <span
                    className={`truncate text-lg font-semibold text-sidebar-fg min-[900px]:text-xl ${rail ? 'min-[900px]:sr-only' : ''}`}
                  >
                    {orgName}
                  </span>
                </>
              )
            ) : (
              <>
                <LogoMark onFill className="h-8 w-8 flex-none min-[900px]:h-9 min-[900px]:w-9" />
                <LogoName
                  onFill
                  className={`truncate text-lg min-[900px]:text-xl ${rail ? 'min-[900px]:sr-only' : ''}`}
                />
                {orgLogo ? (
                  <OrgLogoImage
                    logo={orgLogo}
                    className={`ml-1 h-8 max-w-[6rem] ${rail ? 'min-[900px]:hidden' : ''}`}
                  />
                ) : null}
              </>
            )}
          </Link>
          {/* Below 900 px the panel is a top bar: the sub-logo sits beside the organisation's. */}
          {place === 'sub' && !wide && !drawer ? (
            <WithWanSurvey onFill className="flex-none" />
          ) : null}
          {account ? <div className="flex-none">{account}</div> : null}
          {drawer ? (
            <button
              type="button"
              aria-label={t('app.closeNav')}
              title={t('app.closeNav')}
              onClick={drawer.onClose}
              className="grid h-11 w-11 flex-none place-items-center rounded-full hover:bg-sidebar-fg/10"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          ) : wide ? (
            <button
              type="button"
              aria-pressed={!compact}
              aria-label={compact ? t('app.expandPanel') : t('app.compactPanel')}
              title={compact ? t('app.expandPanel') : t('app.compactPanel')}
              onClick={() => {
                setCompact(!compact);
                setOver(false);
              }}
              // A round tab on the panel's right edge at the logo's height (where it is found
              // without looking for it, and away from the logo): fixed, so the panel's own
              // clipping does not cut the half that sticks out; it follows the panel's width
              // (the rail, or the panel open over the content while pointed at).
              className={`fixed top-[30px] z-40 grid h-7 w-7 place-items-center rounded-full border border-slate-200 bg-white text-navy shadow-card transition-[left,background-color,color] duration-200 hover:bg-indigo-50 hover:text-indigo-ink-700 focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-accent! dark:border-sidebar-fg/30 dark:bg-navy-fill dark:text-sidebar-fg dark:hover:bg-sidebar-fg/20 ${
                rail ? 'left-[58px]' : 'left-[282px]'
              }`}
              data-testid="panel-toggle"
            >
              {compact ? (
                <ChevronRightIcon className="h-4 w-4" />
              ) : (
                <ChevronLeftIcon className="h-4 w-4" />
              )}
            </button>
          ) : null}
        </div>
        {!waiting ? (
          <nav
            aria-label={t('app.mainNav')}
            className={
              drawer
                ? 'flex min-w-0 flex-col gap-1'
                : // Wide: it scrolls by itself (a thin bar in the panel's colours), with room
                  // on both sides for the focus ring, which the scroll box would cut.
                  '-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 pb-1 min-[900px]:-mx-2 min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:flex-col min-[900px]:gap-1 min-[900px]:overflow-x-hidden min-[900px]:overflow-y-auto min-[900px]:overscroll-contain min-[900px]:px-2 min-[900px]:py-1 min-[900px]:nav-scroll'
            }
          >
            {link('/', t('app.home'), <HomeIcon />, true)}
            {shownProjects.length
              ? sectionRow(
                  'projects',
                  '/projects',
                  t('app.projects'),
                  link('/projects', t('app.projects'), <FolderIcon />),
                  'nav-projects',
                )
              : link('/projects', t('app.projects'), <FolderIcon />)}
            {nested && shownProjects.length && sectionOpen('projects', '/projects') ? (
              <ul
                id="nav-projects"
                aria-label={t('app.projects')}
                className="mb-1 ml-[1.375rem] flex flex-col gap-0.5 border-l border-sidebar-fg/15 pl-3"
              >
                {shownProjects.slice(0, MAX_PROJECTS).map((p) => (
                  <li key={p.id}>
                    <Link to="/projects/$projectId" params={{ projectId: p.id }} className={subCls}>
                      <ClipboardIcon className={subIcon} />
                      <span className="truncate">{p.name}</span>
                    </Link>
                  </li>
                ))}
                {shownProjects.length > MAX_PROJECTS ? (
                  <li>
                    <Link
                      to="/projects"
                      activeOptions={{ exact: true }}
                      className={`${subCls} italic`}
                    >
                      <FolderIcon className={subIcon} />
                      <span className="truncate">{t('app.allProjects')}</span>
                    </Link>
                  </li>
                ) : null}
              </ul>
            ) : null}
            {admin.length
              ? sectionRow(
                  'admin',
                  '/admin',
                  t('app.admin'),
                  link('/admin', t('app.admin'), <CogIcon />),
                  'nav-admin',
                )
              : null}
            {nested && admin.length && sectionOpen('admin', '/admin') ? (
              <div
                id="nav-admin"
                role="group"
                aria-label={t('app.admin')}
                className="ml-[1.375rem] flex flex-col gap-2 border-l border-sidebar-fg/15 pl-3"
              >
                {/* The pages in blocks, each under a small heading. */}
                {admin.map(({ group, sections }) => (
                  <div key={group} className="flex flex-col gap-0.5">
                    <p
                      id={`admin-group-${group}`}
                      className="px-2.5 pt-1 text-xs font-semibold uppercase tracking-wide text-sidebar"
                    >
                      {t(`admin.groups.${group}`)}
                    </p>
                    <ul aria-labelledby={`admin-group-${group}`} className="flex flex-col gap-0.5">
                      {sections.map((a) => {
                        const Icon = ADMIN_ICONS[a.key] ?? CogIcon;
                        return (
                          <li key={a.to}>
                            <Link to={a.to} className={subCls}>
                              <Icon className={subIcon} />
                              <span className="truncate">{t(`admin.${a.key}`)}</span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ) : null}
          </nav>
        ) : null}
        {/* The sub-logo: WanSurvey small at the foot of the panel (only the mark when compact). */}
        {place === 'sub' ? (
          <WithWanSurvey
            onFill
            markOnly={rail}
            className={
              drawer
                ? 'mt-auto flex px-3 pb-2'
                : `hidden flex-none min-[900px]:flex ${rail ? '' : 'min-[900px]:px-3'}`
            }
          />
        ) : null}
      </div>
    </header>
  );
}
