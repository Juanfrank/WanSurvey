import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { rememberCredential } from './known-credentials.js';

/** The cookies' names outside production; production prefixes them (`cookieName`). */
export const SESSION_COOKIE = 'ws_sid';
export const CSRF_COOKIE = 'ws_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/** The prefix production gives the session cookies. */
export const HOST_PREFIX = '__Host-';

/**
 * A session cookie's name. In production it starts with `__Host-`: browsers then keep it only
 * when it is Secure, has Path=/ and no Domain, so neither a sibling subdomain nor a page over
 * plain HTTP can plant or overwrite it (session fixation). Over plain HTTP (development, the
 * tests) a browser would refuse such a cookie, so it keeps its bare name there.
 */
export const cookieName = (config: Pick<AppConfig, 'NODE_ENV'>, base: string): string =>
  config.NODE_ENV === 'production' ? `${HOST_PREFIX}${base}` : base;

/** The session cookie the request sent, under the name this installation gives it. */
export const sessionCookie = (req: Request, config: Pick<AppConfig, 'NODE_ENV'>): unknown =>
  requestCookie(req, cookieName(config, SESSION_COOKIE));

/**
 * A cookie the request sent, as cookie-parser read it: text, or an object for a `j:` cookie.
 * Nothing when the parser did not run on this request (it is set up in `createApp`).
 */
export const requestCookie = (req: Request, name: string): unknown =>
  (req.cookies as Record<string, unknown> | undefined)?.[name];

/**
 * Sets the cookies of a new session, kept by the browser `maxAgeHours` (the session's absolute
 * lifetime, `sessionAbsoluteHours` of the installation's settings). The session counts as
 * accepted from now on (its requests count against itself, not its address: `rememberCredential`).
 */
export function setSessionCookies(
  res: Response,
  config: Pick<AppConfig, 'NODE_ENV'>,
  sid: string,
  csrf: string,
  maxAgeHours: number,
) {
  rememberCredential(sid);
  const base: CookieOptions = {
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: maxAgeHours * 3600_000,
  };
  res.cookie(cookieName(config, SESSION_COOKIE), sid, { ...base, httpOnly: true });
  // Readable by the web app, which echoes it in the X-CSRF-Token header.
  res.cookie(cookieName(config, CSRF_COOKIE), csrf, { ...base, httpOnly: false });
}

/** Clears both names: a browser may still hold the bare ones from before the prefix. */
export function clearSessionCookies(res: Response, config: Pick<AppConfig, 'NODE_ENV'>) {
  const secure = config.NODE_ENV === 'production';
  for (const base of [SESSION_COOKIE, CSRF_COOKIE]) {
    res.clearCookie(base, { path: '/' });
    if (secure) res.clearCookie(`${HOST_PREFIX}${base}`, { path: '/', secure: true });
  }
}
