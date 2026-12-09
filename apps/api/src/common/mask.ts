import { isUuid } from './uuid.js';

/**
 * A request URL with its secret parts hidden for the logs: path segments that look like tokens
 * (24 or more URL-safe characters, ids aside) and `token`-like query parameters, and `params`: the web survey sends there the link's own
 * parameters (`?nombre=…`), which can hold what a free-text question was given.
 */
export function maskTokens(url: string | undefined): string | undefined {
  if (!url) return url;
  const [path, query] = url.split('?', 2) as [string, string | undefined];
  const masked = path.replace(/[A-Za-z0-9_-]{24,}/g, (s) => (isUuid(s) ? s : '…'));
  if (query === undefined) return masked;
  const q = query.replace(/((?:^|&)(?:token|t|code|state|params)=)[^&]*/gi, '$1…');
  return `${masked}?${q}`;
}
