import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { z } from 'zod';

/**
 * The answers of the integration API, version 1, as the OpenAPI document describes them
 * (`apps/api/openapi.ext.json`, written by `pnpm --filter @wansurvey/api openapi:ext`). These
 * schemas only describe: the handlers build the answers. They are the contract that only grows
 * (ADR 0001), which CI checks against the base branch's file (`oasdiff breaking`).
 *
 * Objects are written as JSON Schema for OpenAPI 3.0 without `additionalProperties: false`: a
 * field added later is not a breaking change, and a client must accept it.
 */
const schema = (s: z.ZodType) =>
  z.toJSONSchema(s, {
    target: 'openapi-3.0',
    io: 'input',
    // A date in a query (`since`) is sent as an ISO 8601 instant.
    unrepresentable: 'any',
    override: (ctx) => {
      if (ctx.zodSchema._zod.def.type === 'date') {
        ctx.jsonSchema.type = 'string';
        ctx.jsonSchema.format = 'date-time';
      }
      // An integer's bounds are JavaScript's safe range unless the schema sets its own: noise.
      if (ctx.jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete ctx.jsonSchema.minimum;
      if (ctx.jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete ctx.jsonSchema.maximum;
    },
  }) as Record<string, unknown>;

const Id = z.string().meta({ format: 'uuid' });
const At = z.string().meta({ format: 'date-time' });
const Next = z.string().nullable().describe('The `after` of the next page; null on the last page.');

export const ExtProject = z.object({
  id: Id,
  code: z.string(),
  name: z.string(),
  status: z.string(),
  timezone: z.string(),
  languages: z.array(z.string()),
  modes: z.array(z.string()),
  createdAt: At,
});

export const ExtCase = z.object({
  id: Id,
  externalId: z.string(),
  questionnaireId: Id.nullable(),
  sample: z
    .record(z.string(), z.unknown())
    .describe('The sample fields; personal ones masked (`•••`).'),
  status: z.string(),
  disposition: z.string().nullable(),
  assignedTo: Id.nullable(),
  assignedAt: At.nullable(),
  attempts: z.int(),
  createdAt: At,
  updatedAt: At,
});

export const ExtInterview = z.object({
  id: Id,
  caseId: Id.nullable(),
  questionnaireVersionId: Id,
  mode: z.string(),
  status: z.string(),
  disposition: z.string().nullable(),
  language: z.string(),
  startedAt: At,
  submittedAt: At.nullable(),
  activeMs: z.int(),
  sampled: z.boolean(),
});

export const ExtAuditEntry = z.object({
  id: Id,
  tenantId: Id,
  actorUserId: Id.nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.string().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
  at: At,
});

/** An error, as problem details (RFC 9457) with the API's own members. */
export const ExtProblem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int(),
  detail: z.string().optional(),
  code: z.string().optional().describe('What went wrong, for a program to act on.'),
  message: z.string().optional(),
  retryAfter: z.int().optional().describe('Seconds to wait (429).'),
});

const ERRORS = {
  400: 'The query is not valid',
  401: 'No valid key',
  403: 'The key lacks the scope, or asked for what no key may read',
  404: 'Not found, or outside the key’s project',
  429: 'Past the key’s requests per minute',
} as const;

/**
 * The answer of a route: its 200 body (a page with `next` when `paged`) and the errors it can
 * answer, besides 401 and 429, which every route can.
 */
export const ExtAnswer = (
  data: z.ZodType,
  opts: { paged?: boolean; errors: (400 | 403 | 404)[] },
) =>
  applyDecorators(
    ApiBearerAuth(),
    ApiOkResponse({
      description: 'OK',
      schema: schema(
        opts.paged
          ? z.object({ data: z.array(data), next: Next })
          : z.object({ data: z.array(data) }),
      ),
    }),
    ...([401, 429, ...opts.errors] as const).map((status) =>
      ApiResponse({
        status,
        description: ERRORS[status],
        content: { 'application/problem+json': { schema: schema(ExtProblem) } },
      }),
    ),
  );

/** The query parameters of a route, from the schema its ZodPipe validates. */
export const ExtQuery = (query: z.ZodObject) => {
  const json = schema(query) as {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  return applyDecorators(
    ...Object.entries(json.properties ?? {}).map(([name, s]) => {
      const { description, ...rest } = s;
      return ApiQuery({
        name,
        required: json.required?.includes(name) ?? false,
        schema: rest,
        ...(typeof description === 'string' ? { description } : {}),
      });
    }),
  );
};
