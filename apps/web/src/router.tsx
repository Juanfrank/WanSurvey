import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  Outlet,
} from '@tanstack/react-router';
import { isRespondentPath, loadCatalogue } from './i18n.js';
import { parseFeedbackSearch, type FeedbackSearch } from './respondent/public-routes.js';
import { usePageTitle } from './routes/pageTitle.js';
import { PageLoadBar } from './routes/PageLoadBar.js';
import { RouteError } from './routes/RouteError.js';

// Every page loads when opened: a web respondent downloads none of the staff application (H6).
const AppLayout = lazyRouteComponent(() => import('./routes/AppLayout.js'), 'AppLayout');
const HomePage = lazyRouteComponent(() => import('./routes/HomePage.js'), 'HomePage');
const LoginPage = lazyRouteComponent(() => import('./routes/LoginPage.js'), 'LoginPage');
const TwoFactorPage = lazyRouteComponent(
  () => import('./routes/TwoFactorPages.js'),
  'TwoFactorPage',
);
const TwoFactorSetupPage = lazyRouteComponent(
  () => import('./routes/TwoFactorPages.js'),
  'TwoFactorSetupPage',
);
const WaitingPage = lazyRouteComponent(() => import('./routes/WaitingPage.js'), 'WaitingPage');
const NotFoundPage = lazyRouteComponent(() => import('./routes/NotFoundPage.js'), 'NotFoundPage');
const passwordPage = (name: 'AcceptInvitationPage' | 'ResetPasswordPage' | 'ForgotPasswordPage') =>
  lazyRouteComponent(() => import('./routes/PasswordPages.js'), name);

function Root() {
  usePageTitle();
  return (
    <>
      <PageLoadBar />
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({
  component: Root,
  // Staff pages need the interface's words, also when coming from a respondent's page.
  beforeLoad: ({ location }) => (isRespondentPath(location.pathname) ? undefined : loadCatalogue()),
  // An address that leads nowhere (see `notFoundMode` below).
  notFoundComponent: NotFoundPage,
});

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
  validateSearch: (s: Record<string, unknown>): { sso_error?: string } =>
    typeof s.sso_error === 'string' ? { sso_error: s.sso_error } : {},
});
const twoFactorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/2fa',
  component: TwoFactorPage,
});
const twoFactorSetupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login/2fa/setup',
  component: TwoFactorSetupPage,
});

// Links from e-mails (an invitation, a password reset) and asking for one.
const acceptInvitationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/accept-invitation',
  component: passwordPage('AcceptInvitationPage'),
});
const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password',
  component: passwordPage('ResetPasswordPage'),
});
const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: passwordPage('ForgotPasswordPage'),
});

// Respondent pages: outside the staff application, no sign-in (the link is the credential).
const respondentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/s/$token',
  component: lazyRouteComponent(() => import('./respondent/RouterPages.js'), 'RespondentRoute'),
});
const openLinkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/o/$slug',
  component: lazyRouteComponent(() => import('./respondent/RouterPages.js'), 'OpenLinkRoute'),
});
// Quick feedback (F1): a face per link, or the widget for an iframe.
const feedbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/f/$slug',
  component: lazyRouteComponent(() => import('./respondent/RouterPages.js'), 'FeedbackRoute'),
  validateSearch: (s: Record<string, unknown>): FeedbackSearch => parseFeedbackSearch(s),
});
const unsubscribeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/u/$token',
  component: lazyRouteComponent(() => import('./respondent/RouterPages.js'), 'UnsubscribeRoute'),
});

// About, Privacy and Terms: public, so a person can read them before signing in or answering; inside
// the application's frame for people who work in it.
const infoRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'info',
  component: lazyRouteComponent(() => import('./routes/InfoPages.js'), 'InfoLayout'),
});
const aboutRoute = createRoute({
  getParentRoute: () => infoRoute,
  path: '/about',
  component: lazyRouteComponent(() => import('./routes/InfoPages.js'), 'AboutPage'),
});
const privacyRoute = createRoute({
  getParentRoute: () => infoRoute,
  path: '/privacy',
  component: lazyRouteComponent(() => import('./routes/InfoPages.js'), 'PrivacyPage'),
});

const termsRoute = createRoute({
  getParentRoute: () => infoRoute,
  path: '/terms',
  component: lazyRouteComponent(() => import('./routes/InfoPages.js'), 'TermsPage'),
});

// The installation wizard: public, because there is no database to sign in to until it is done.
const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: lazyRouteComponent(() => import('./setup/SetupPage.js'), 'SetupPage'),
});

const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: AppLayout });
const homeRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: HomePage });
const waitingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/waiting',
  component: WaitingPage,
});
// The person's own account: where they are signed in.
const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/account',
  component: lazyRouteComponent(() => import('./routes/AccountPage.js'), 'AccountPage'),
});
// Where Microsoft's sign-in again for a sensitive action comes back to, in its own window.
const reauthDoneRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reauth-done',
  component: lazyRouteComponent(() => import('./ui/reauth.js'), 'ReauthDonePage'),
});
// Administration: people and roles, teams, the organisation, the activity log.
const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin',
  component: lazyRouteComponent(() => import('./admin/AdminLayout.js'), 'AdminLayout'),
});
const adminUsersRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'users',
  component: lazyRouteComponent(() => import('./team/TeamPage.js'), 'TeamPage'),
  // The list's filters given in the address (the links of the administration overview).
  // `invite`: a project's id, to open the invitation with a role in that project.
  validateSearch: (
    s: Record<string, unknown>,
  ): { status?: string; twoStep?: string; invite?: string } =>
    Object.fromEntries(
      ['status', 'twoStep', 'invite'].flatMap((k) => (typeof s[k] === 'string' ? [[k, s[k]]] : [])),
    ),
});
const adminTeamsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'teams',
  component: lazyRouteComponent(() => import('./admin/TeamsPage.js'), 'TeamsPage'),
});
const adminRolesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'roles',
  component: lazyRouteComponent(() => import('./admin/RolesPage.js'), 'RolesPage'),
});
const adminOrganisationRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'organisation',
  component: lazyRouteComponent(() => import('./admin/OrganisationPage.js'), 'OrganisationPage'),
});
const adminInstallationRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'installation',
  component: lazyRouteComponent(() => import('./admin/InstallationPage.js'), 'InstallationPage'),
});
const adminAuditRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'audit',
  component: lazyRouteComponent(() => import('./admin/AuditPage.js'), 'AuditPage'),
  // The activity log's filters given in the address, as text.
  validateSearch: (s: Record<string, unknown>): Record<string, string> =>
    Object.fromEntries(
      ['actor', 'projectId', 'caseRef', 'preset'].flatMap((k) =>
        typeof s[k] === 'string' || typeof s[k] === 'number' ? [[k, String(s[k])]] : [],
      ),
    ),
});
const adminApiKeysRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'api-keys',
  component: lazyRouteComponent(() => import('./admin/ApiKeysPage.js'), 'ApiKeysPage'),
});
const adminRegistryRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'registry',
  component: lazyRouteComponent(() => import('./admin/RegistryPage.js'), 'RegistryPage'),
});
const adminPrivacyRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'privacy',
  component: lazyRouteComponent(
    () => import('./admin/PrivacyRequestsPage.js'),
    'PrivacyRequestsPage',
  ),
});
const adminWebhooksRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'webhooks',
  component: lazyRouteComponent(() => import('./admin/WebhooksPage.js'), 'WebhooksPage'),
});
// The old address of the people page.
const teamRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/team',
  beforeLoad: () => {
    throw redirect({ to: '/admin/users' });
  },
});
// The preview (logic engine, renderer, samples) loads only when opened.
const previewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/preview',
  component: lazyRouteComponent(() => import('./preview/PreviewPage.js'), 'PreviewPage'),
});

// The designer (editor, logic engine, preview) also loads only when opened.
const projectsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects',
  component: lazyRouteComponent(() => import('./designer/ProjectPages.js'), 'ProjectsPage'),
});
const projectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId',
  component: lazyRouteComponent(() => import('./designer/ProjectPages.js'), 'ProjectPage'),
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    tab?: string;
    notice?: string;
    call?: string;
    q?: string;
    case?: string;
    interviewer?: string;
    result?: string;
    topic?: string;
  } => ({
    ...(typeof s.tab === 'string' ? { tab: s.tab } : {}),
    // The review queue filtered by interviewer and result (from Metrics, for one).
    ...(typeof s.interviewer === 'string' ? { interviewer: s.interviewer } : {}),
    ...(typeof s.result === 'string' ? { result: s.result } : {}),
    // The settings topic to open (the goals, the privacy).
    ...(typeof s.topic === 'string' ? { topic: s.topic } : {}),
    // The questionnaire whose cases, web surveys or paper forms are shown.
    ...(typeof s.q === 'string' ? { q: s.q } : {}),
    // The case open in the case list, so it can be linked to and Back closes it.
    ...(typeof s.case === 'string' ? { case: s.case } : {}),
    ...(typeof s.notice === 'string' ? { notice: s.notice } : {}),
    // A case to call at once (from the case drawer).
    ...(typeof s.call === 'string' ? { call: s.call } : {}),
  }),
});
const designerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/questionnaires/$qid',
  component: lazyRouteComponent(() => import('./designer/DesignerPage.js'), 'DesignerPage'),
  // The tab and sub-tab (design, distribution, settings), kept so Back and reload return there;
  // the mode the preview starts in (from the project setup's test step).
  validateSearch: (
    s: Record<string, unknown>,
  ): { tab?: string; sub?: string; notice?: string; mode?: string } => ({
    ...(typeof s.tab === 'string' ? { tab: s.tab } : {}),
    ...(typeof s.sub === 'string' ? { sub: s.sub } : {}),
    ...(typeof s.notice === 'string' ? { notice: s.notice } : {}),
    ...(typeof s.mode === 'string' ? { mode: s.mode } : {}),
  }),
});

// The project setup wizard (ADR 0003): opened after creating a project.
const projectSetupRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/setup',
  component: lazyRouteComponent(() => import('./wizard/ProjectSetupPage.js'), 'ProjectSetupPage'),
  validateSearch: (s: Record<string, unknown>): { step?: string } =>
    typeof s.step === 'string' ? { step: s.step } : {},
});

const interviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/interviews/$interviewId',
  component: lazyRouteComponent(() => import('./interview/InterviewPage.js'), 'InterviewPage'),
});

// Offline work on a device (CAPI): loads from the service worker's cache with no connection.
const deviceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/device',
  component: lazyRouteComponent(() => import('./device/DevicePage.js'), 'DevicePage'),
  validateSearch: (s: Record<string, unknown>): { notice?: string } =>
    typeof s.notice === 'string' ? { notice: s.notice } : {},
});

// Paper forms to print (PAPI).
const printRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/papi/print',
  component: lazyRouteComponent(() => import('./papi/PrintPage.js'), 'PrintPage'),
  validateSearch: (
    s: Record<string, unknown>,
  ): { filter?: string; limit?: number; caseIds?: string; q?: string } => ({
    ...(typeof s.filter === 'string' ? { filter: s.filter } : {}),
    ...(typeof s.q === 'string' ? { q: s.q } : {}),
    ...(typeof s.limit === 'number' ? { limit: s.limit } : {}),
    ...(typeof s.caseIds === 'string' ? { caseIds: s.caseIds } : {}),
  }),
});

const feedbackPrintRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/feedback/$pointId/print',
  component: lazyRouteComponent(
    () => import('./feedback/FeedbackPrintPage.js'),
    'FeedbackPrintPage',
  ),
});

// Answer review (slice 11).
const reviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/review/$interviewId',
  component: lazyRouteComponent(() => import('./review/ReviewPage.js'), 'ReviewPage'),
});

// Results (slice 12): the printable summary, and the read-only summary shared with clients.
const summaryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects/$projectId/summary',
  component: lazyRouteComponent(() => import('./analysis/SummaryPage.js'), 'SummaryPage'),
  validateSearch: (s: Record<string, unknown>) =>
    Object.fromEntries(
      ['questionnaireId', 'mode', 'from', 'to', 'where', 'approvedOnly']
        .filter((k) => typeof s[k] === 'string' || typeof s[k] === 'boolean')
        .map((k) => [k, s[k]]),
    ) as Record<string, string | boolean>,
});
const shareRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/share/$token',
  component: lazyRouteComponent(() => import('./analysis/SummaryPage.js'), 'SharePage'),
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  twoFactorRoute,
  twoFactorSetupRoute,
  acceptInvitationRoute,
  resetPasswordRoute,
  forgotPasswordRoute,
  respondentRoute,
  openLinkRoute,
  feedbackRoute,
  unsubscribeRoute,
  shareRoute,
  setupRoute,
  reauthDoneRoute,
  infoRoute.addChildren([aboutRoute, privacyRoute, termsRoute]),
  appRoute.addChildren([
    homeRoute,
    waitingRoute,
    accountRoute,
    previewRoute,
    teamRoute,
    adminRoute.addChildren([
      adminUsersRoute,
      adminTeamsRoute,
      adminRolesRoute,
      adminOrganisationRoute,
      adminInstallationRoute,
      adminAuditRoute,
      adminApiKeysRoute,
      adminRegistryRoute,
      adminPrivacyRoute,
      adminWebhooksRoute,
    ]),
    projectsRoute,
    projectRoute,
    designerRoute,
    projectSetupRoute,
    interviewRoute,
    deviceRoute,
    printRoute,
    feedbackPrintRoute,
    reviewRoute,
    summaryRoute,
  ]),
]);

// Every unknown address shows the same page, outside the application's frame.
// A page that fails shows the application's own error page, in place of the page (not the
// router's, in English and with no way on).
export const router = createRouter({
  routeTree,
  notFoundMode: 'root',
  defaultErrorComponent: RouteError,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
