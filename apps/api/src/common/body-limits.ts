import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';

const KB = 1024;
const MB = 1024 * KB;

/** A JSON body on most routes: settings, forms, a case, a comment. */
export const DEFAULT_JSON_LIMIT = 100 * KB;
/** The respondent's and the other routes anyone can reach (`/api/v1/public/…`, webhooks). */
export const PUBLIC_JSON_LIMIT = 512 * KB;
/** Bulk work on lists the API takes whole: up to 50 000 case ids, 1000 texts to code. */
export const BULK_JSON_LIMIT = 2 * MB;
/** Questionnaire definitions and interview synchronisation. */
export const LARGE_JSON_LIMIT = 5 * MB;
/** Form posts (urlencoded): nothing of ours sends large ones. */
export const FORM_LIMIT = 100 * KB;
/** Arrays and objects inside one another, at most: far deeper than any questionnaire or sync. */
export const MAX_JSON_DEPTH = 64;

/**
 * Multer's limits for a file upload (multipart/form-data): the file's own size, and few, small
 * text fields beside it. Left to multer, fields and parts are unbounded and each field may hold
 * 1 MB, all kept in memory. Our forms send the file(s) and at most four short fields (an import's
 * sheet, target, source label and questionnaire; a logo's text alternative).
 */
export function uploadLimits(fileSize: number, files = 1) {
  const fields = 10;
  return { fileSize, files, fields, fieldSize: 4 * KB, parts: files + fields, headerPairs: 100 };
}

const ID = '[^/]+';
const P = `/api/v1/projects/${ID}`;

/**
 * Routes whose bodies may be larger than the default, by method and path (paths are compared
 * as written: routing is case-sensitive, app.ts). Everything else under /api/v1/public/ gets
 * PUBLIC_JSON_LIMIT, the rest DEFAULT_JSON_LIMIT. A route added here needs a reason.
 */
const ROUTES: { method: string; path: RegExp; limit: number }[] = [
  // The designer saves the whole draft; a new questionnaire may come from a JSON file.
  { method: 'PUT', path: new RegExp(`^${P}/questionnaires/${ID}/draft$`), limit: LARGE_JSON_LIMIT },
  { method: 'POST', path: new RegExp(`^${P}/questionnaires$`), limit: LARGE_JSON_LIMIT },
  // A library entry is a block or roster of a questionnaire, with all its translations.
  { method: 'POST', path: /^\/api\/v1\/library$/, limit: LARGE_JSON_LIMIT },
  // A device's sync (up to 50 interviews), and the respondent's own (answers and snapshot).
  { method: 'POST', path: /^\/api\/v1\/interviews\/sync$/, limit: LARGE_JSON_LIMIT },
  { method: 'POST', path: new RegExp(`^/api/v1/public/s/${ID}/sync$`), limit: LARGE_JSON_LIMIT },
  // The registry's file loads: 2000 rows a request, each with a note of up to 1000 characters.
  {
    method: 'POST',
    path: /^\/api\/v1\/registry\/(?:no-contact|participations)\/import$/,
    limit: LARGE_JSON_LIMIT,
  },
  // The path an interview walked (up to 20 000 steps) when it is submitted, on a device or by
  // the respondent.
  { method: 'POST', path: new RegExp(`^/api/v1/interviews/${ID}/submit$`), limit: BULK_JSON_LIMIT },
  { method: 'POST', path: new RegExp(`^/api/v1/public/s/${ID}/submit$`), limit: BULK_JSON_LIMIT },
  // Case lists of up to 50 000 ids: assigning, sharing out, applying the assignment rules.
  {
    method: 'POST',
    path: new RegExp(
      `^${P}/(?:cases/assign|cases/distribute|cases/distribute/preview|assignments/apply)$`,
    ),
    limit: BULK_JSON_LIMIT,
  },
  // Coding open answers: up to 1000 texts of up to 2000 characters at once (up to 6 MB as
  // UTF-8 at worst; 5 MB covers any real list), and a code list of 500 labels.
  { method: 'POST', path: new RegExp(`^${P}/coding/${ID}/assign$`), limit: LARGE_JSON_LIMIT },
  { method: 'PUT', path: new RegExp(`^${P}/coding/${ID}/codes$`), limit: BULK_JSON_LIMIT },
  // An import's mapping: one entry per column of the file.
  { method: 'PUT', path: new RegExp(`^${P}/imports/${ID}/mapping$`), limit: BULK_JSON_LIMIT },
  // The mail provider's delivery events, up to 500 a call.
  { method: 'POST', path: /^\/api\/v1\/webhooks\/mail$/, limit: PUBLIC_JSON_LIMIT },
];

/** The largest JSON body this request may carry. */
export function jsonLimitFor(method: string, path: string): number {
  // Routing ignores one trailing slash (Express's default), so the limits do too.
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  for (const r of ROUTES) if (r.method === method && r.path.test(path)) return r.limit;
  return path.startsWith('/api/v1/public/') ? PUBLIC_JSON_LIMIT : DEFAULT_JSON_LIMIT;
}

/**
 * Whether JSON text nests arrays and objects deeper than `max`, read from the raw bytes before
 * anything parses them: brackets inside strings do not count (escapes skipped). Parsing a few MB
 * of `[[[[…` takes most of a second and recursive validation can overflow the stack; this scan
 * is linear and cheap. Only UTF-8 is scanned (the bytes of `"`, `\`, `[`, `{`, `]` and `}`
 * never occur inside another character there), so other charsets are refused before.
 */
export function jsonTooDeep(buf: Uint8Array, max = MAX_JSON_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (inString) {
      if (c === 0x5c) i++;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > max) return true;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return false;
}

class BodyError extends Error {
  constructor(
    readonly type: string,
    readonly status: number,
  ) {
    super(type);
  }
}

function refuse(res: Response, err: { type?: string }) {
  const answer =
    err.type === 'entity.too.large'
      ? { statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large' }
      : err.type === 'json.too.deep'
        ? {
            statusCode: 400,
            code: 'JSON_TOO_DEEP',
            message: `The request nests data more than ${MAX_JSON_DEPTH} levels deep`,
          }
        : err.type === 'charset.unsupported' || err.type === 'encoding.unsupported'
          ? { statusCode: 415, code: 'UNSUPPORTED_ENCODING', message: 'Send the body as UTF-8' }
          : {
              statusCode: 400,
              code: 'INVALID_BODY',
              message: 'The request body could not be read',
            };
  if (!res.headersSent) res.status(answer.statusCode).json(answer);
}

/**
 * The JSON and form body parsers, with a size limit chosen by route (jsonLimitFor) and a depth
 * limit on JSON (jsonTooDeep), in place of Nest's global ones. A body announced larger than its
 * limit is refused at once; one that grows past it while read (no Content-Length) is cut there. Bodies of other types (files, recordings) are left to
 * their routes.
 */
export function bodyParsers(): RequestHandler {
  const verify = (_req: Request, _res: Response, buf: Buffer, encoding: string) => {
    if (encoding !== 'utf-8') throw new BodyError('charset.unsupported', 415);
    if (jsonTooDeep(buf)) throw new BodyError('json.too.deep', 400);
  };
  const json = new Map<number, RequestHandler>();
  const jsonFor = (limit: number) => {
    let parser = json.get(limit);
    if (!parser) json.set(limit, (parser = express.json({ limit, verify })));
    return parser;
  };
  const form = express.urlencoded({ extended: false, limit: FORM_LIMIT });
  return (req: Request, res: Response, next: NextFunction) => {
    const isJson = !!req.is('application/json');
    const isForm = !isJson && !!req.is('application/x-www-form-urlencoded');
    if (!isJson && !isForm) return next();
    const limit = isJson ? jsonLimitFor(req.method, req.path) : FORM_LIMIT;
    const length = Number(req.headers['content-length']);
    // Refused before a byte is read; Node discards the rest of the body unparsed.
    if (length > limit) return refuse(res, { type: 'entity.too.large' });
    (isJson ? jsonFor(limit) : form)(req, res, (err?: unknown) => {
      if (err) return refuse(res, err as { type?: string });
      next();
    });
  };
}
