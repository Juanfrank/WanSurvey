import type { OrgTheme } from '@wansurvey/schema';
/** The body of an error answer: the server's `{ code, message, ... }`. */
export type ApiErrorBody = {
  code?: string;
  message?: string;
  ssoStartUrl?: string;
  [k: string]: unknown;
};

/**
 * Reads parsed JSON as an error body. The API answers an object, but a proxy or an outage can
 * answer something else (nothing, a string, a list): that gives `{}`, and so does a field of
 * the wrong type.
 */
export function errorBody(json: unknown): ApiErrorBody {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return {};
  const body: ApiErrorBody = { ...json };
  for (const k of ['code', 'message', 'ssoStartUrl'] as const)
    if (typeof body[k] !== 'string') delete body[k];
  return body;
}

/** Thin client for the WanSurvey API: same-origin cookies, CSRF header on writes. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
    /** Seconds the server asked to wait (Retry-After), when it said. */
    readonly retryAfter?: number,
  ) {
    super(body.message ?? `HTTP ${status}`);
    this.name = 'ApiError';
  }
  get code(): string | undefined {
    return this.body.code;
  }
}

export function readCookie(name: string): string | null {
  const hit = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null;
}

/**
 * The session's CSRF token. Production names its cookie `__Host-ws_csrf` (a cookie no other
 * subdomain or plain-HTTP page can set); development and the tests, `ws_csrf`.
 */
export const csrfToken = (): string | null => readCookie('__Host-ws_csrf') ?? readCookie('ws_csrf');

type ApiInit = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /**
   * Lets the request finish while the page is closing (autosave on leave), when its body fits
   * the browser's keepalive budget (`KEEPALIVE_MAX_BYTES`); a larger one is sent as a plain
   * request, which a closing page may cut short.
   */
  keepalive?: boolean;
  /**
   * A creation the server must not do twice (waves, exports, keys, sample batches...): sent with
   * an `Idempotency-Key` made for this call, so one user action has one key. Its automatic tries
   * reuse it (a lost connection, 503 busy, and 409 while the first try is still running): the
   * server then answers what the first did instead of creating it again.
   */
  idempotent?: boolean;
};

/** A new key for one action: a UUID (also where `randomUUID` is missing: plain http). */
export function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  const v = new DataView(b.buffer);
  v.setUint8(6, (v.getUint8(6) & 0x0f) | 0x40);
  v.setUint8(8, (v.getUint8(8) & 0x3f) | 0x80);
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Waits about `seconds` (the server's Retry-After, at most 5 s), with a little jitter. */
const pause = (seconds: number) =>
  new Promise((ok) => setTimeout(ok, Math.min(seconds, 5) * 1000 + Math.random() * 300));

/** The error code of an answer, without using up its body. */
const codeOf = (res: Response): Promise<string | undefined> =>
  res
    .clone()
    .json()
    .then((b: unknown) => errorBody(b).code)
    .catch(() => undefined);

/**
 * The most request body, in bytes, this page has in flight with `keepalive` at one time. The
 * Fetch standard refuses a keepalive request (it fails at once, with no request made) when its
 * body and those of the page's other keepalive requests still in flight pass 64 KiB together,
 * which is exactly when the page is closing and the send matters. 60 KB leaves room for
 * anything else on the page that uses the same budget (`sendBeacon` among them). A larger send
 * goes without keepalive: it still arrives when the page only goes to the background, and when
 * the page closes the data waits on the device (the outbox in IndexedDB, or the respondent's
 * copy) for the next send.
 */
export const KEEPALIVE_MAX_BYTES = 60 * 1024;
let keepaliveInFlight = 0;

/** Takes `bytes` of the keepalive budget if they fit; false (nothing taken) when they do not. */
function takeKeepalive(bytes: number): boolean {
  if (keepaliveInFlight + bytes > KEEPALIVE_MAX_BYTES) return false;
  keepaliveInFlight += bytes;
  return true;
}

/**
 * Asks the person to sign in again when a sensitive action answers 403 `REAUTH_REQUIRED`; resolves
 * true once they have (the action is then sent once more), false when they gave up. Set by
 * `ReauthHost` (ui/reauth.tsx), mounted with the staff application; without it the refusal is
 * the caller's, as any other.
 */
type ReauthHandler = (body: ApiErrorBody) => Promise<boolean>;
let reauthHandler: ReauthHandler | null = null;

/** Sets the handler of `REAUTH_REQUIRED`; returns what takes it away again. */
export function setReauthHandler(handler: ReauthHandler): () => void {
  reauthHandler = handler;
  return () => {
    if (reauthHandler === handler) reauthHandler = null;
  };
}

/**
 * A request with its status and headers (for answers such as 204 with a reason header). A
 * sensitive action refused for want of a recent sign-in is sent again, once, after the person
 * has signed in again (`setReauthHandler`).
 */
export async function apiFull<T = unknown>(
  path: string,
  init: ApiInit = {},
): Promise<{ status: number; headers: Headers; body: T | null }> {
  try {
    return await apiOnce<T>(path, init);
  } catch (e) {
    const handler = reauthHandler;
    if (!(e instanceof ApiError && e.code === 'REAUTH_REQUIRED' && handler)) throw e;
    if (!(await handler(e.body))) throw e;
    return apiOnce<T>(path, init);
  }
}

async function apiOnce<T>(
  path: string,
  init: ApiInit,
): Promise<{ status: number; headers: Headers; body: T | null }> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const csrf = csrfToken();
  if (method !== 'GET' && csrf) headers['x-csrf-token'] = csrf;
  if (init.idempotent) headers['idempotency-key'] = newIdempotencyKey();
  const json = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  // Measured as sent (UTF-8), not in characters: accents and other scripts take more bytes.
  const bytes = json === undefined ? 0 : new TextEncoder().encode(json).byteLength;
  const keepalive = !!init.keepalive && takeKeepalive(bytes);
  const send = () =>
    fetch(`/api/v1${path}`, {
      method,
      headers,
      credentials: 'include',
      ...(keepalive ? { keepalive: true } : {}),
      ...(json !== undefined ? { body: json } : {}),
    });
  // A busy server (503) asks to come back shortly: reads, and writes sent with a key
  // (`idempotent`), are tried again, twice at most, after the time it gives (capped, with a
  // little jitter). A keyed write is also sent again when the connection failed (it may or may
  // not have arrived), and while the server says its first try still runs (409). Other writes
  // are left to the caller.
  const retryAfter = (r: Response) => Number(r.headers.get('retry-after')) || 1;
  let res!: Response;
  try {
    for (let busy = 0, lost = 0, running = 0; ;) {
      try {
        res = await send();
      } catch (e) {
        if (!init.idempotent || lost++ >= 2) throw e;
        await pause(1);
        continue;
      }
      if (res.status === 503 && (method === 'GET' || init.idempotent) && busy++ < 2) {
        await pause(retryAfter(res));
        continue;
      }
      if (
        res.status === 409 &&
        init.idempotent &&
        running++ < 20 &&
        (await codeOf(res)) === 'IDEMPOTENCY_KEY_IN_FLIGHT'
      ) {
        await pause(retryAfter(res));
        continue;
      }
      break;
    }
  } finally {
    // The answer came (or the send failed): the body no longer counts against the budget.
    if (keepalive) keepaliveInFlight -= bytes;
  }
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  // The API has no database settings yet: only the installation wizard can be shown.
  if (
    res.status === 428 &&
    errorBody(body).code === 'SETUP_REQUIRED' &&
    location.pathname !== '/setup'
  )
    location.assign('/setup');
  if (!res.ok)
    throw new ApiError(
      res.status,
      errorBody(body),
      Number(res.headers.get('retry-after')) || undefined,
    );
  return { status: res.status, headers: res.headers, body: body as T | null };
}

export async function api<T = unknown>(path: string, init: ApiInit = {}): Promise<T> {
  return (await apiFull<T>(path, init)).body as T;
}

export interface TenantSummary {
  id: string;
  slug: string;
  name: string;
}

export interface Me {
  user: { id: string; email: string; name: string; firstName: string | null; totpEnabled: boolean };
  tenantId: string;
  tenants: TenantSummary[];
  /**
   * The installation serves one organisation (SINGLE_TENANT): nothing about choosing or switching
   * organisations, or about "the whole installation", is shown.
   */
  singleTenant?: boolean;
  /** The organisation's default theme and colours, and where the WanSurvey logo goes. */
  theme?: OrgTheme;
  /** The organisation's logo (its address changes with it) and its description. */
  orgLogo?: { url: string; alt: string } | null;
  /** How the organisation writes dates and numbers (BCP 47); null or absent: as the language. */
  formatLocale?: string | null;
  mfaState: 'ok' | 'pending' | 'enroll';
  /** How this session signed in ('sso': Microsoft, whose directory applies its own MFA). */
  authMethod?: 'password' | 'sso' | 'apikey';
  /** Each role with what it allows in this organisation (its permissions may be customised). */
  memberships: {
    role: string;
    projectId: string | null;
    permissions?: string[];
    /** Closed projects an organisation-wide field role no longer reaches. */
    exceptProjects?: string[];
  }[];
  permissions: string[];
  access: { state: 'ok' | 'no_role'; message: string | null };
  /** The terms of use and confidentiality every person accepts before working. */
  terms?: { version: number; acceptedVersion: number | null; accepted: boolean };
}

export interface LoginResponse {
  mfaState: 'ok' | 'pending' | 'enroll';
  csrfToken: string;
  tenant: TenantSummary;
  tenants: TenantSummary[];
}

/** Where to send someone after sign-in, given their session state. */
export function nextRouteFor(me: Pick<Me, 'mfaState' | 'access'>): string | null {
  if (me.mfaState === 'pending') return '/login/2fa';
  if (me.mfaState === 'enroll') return '/login/2fa/setup';
  if (me.access.state === 'no_role') return '/waiting';
  return null;
}

/** Microsoft sign-in: the e-mail's domain, or `org` (as an invitation's link gives it), finds the organisation. */
export function ssoStartUrl(who?: string | { org: string }, returnTo = '/'): string {
  const target: Record<string, string> =
    typeof who === 'string' ? (who ? { email: who } : {}) : (who ?? {});
  const q = new URLSearchParams({ ...target, returnTo });
  return `/api/v1/auth/sso/start?${q.toString()}`;
}

/**
 * Opens another of the person's organisations. One that needs its own Microsoft sign-in (the
 * session came from another directory) sends the browser there; resolves `false` then.
 */
export async function switchTenant(tenantId: string): Promise<boolean> {
  try {
    await api('/auth/switch-tenant', { method: 'POST', body: { tenantId } });
    return true;
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.code === 'SSO_REQUIRED' &&
      typeof err.body.ssoStartUrl === 'string'
    ) {
      window.location.assign(err.body.ssoStartUrl);
      return false;
    }
    throw err;
  }
}

/** What the sign-in page offers, and the installation's mode (`GET /auth/methods`). */
export interface AuthMethods {
  password: boolean;
  microsoftNeedsEmail: boolean;
  /** The installation serves one organisation (SINGLE_TENANT); also in `Me` once signed in. */
  singleTenant?: boolean;
  /** Who must use two-step verification with a password; `admins` only in development and tests. */
  passwordTwoStep?: 'everyone' | 'admins';
}

/** The look of the one organisation of the installation, before signing in (SINGLE_TENANT only). */
export interface OrgLook {
  theme: OrgTheme;
  logo: { url: string; alt: string } | null;
}

/** Multipart upload (sample files); same cookies and CSRF header as `api`. */
export async function upload<T = unknown>(
  path: string,
  form: FormData,
  method: 'POST' | 'PUT' = 'POST',
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const csrf = csrfToken();
  if (csrf) headers['x-csrf-token'] = csrf;
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'include',
    body: form,
  });
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  if (!res.ok)
    throw new ApiError(
      res.status,
      errorBody(body),
      Number(res.headers.get('retry-after')) || undefined,
    );
  return body as T;
}
