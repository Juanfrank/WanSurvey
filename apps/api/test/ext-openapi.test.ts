import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXT_OPENAPI_FILE, extOpenApi, extOpenApiText } from '../src/apikeys/ext-openapi.js';

/**
 * The integration API's contract (ADR 0001): the committed OpenAPI document is the one the routes
 * describe, so CI's `oasdiff breaking` compares the real API with the base branch's.
 */
describe('the integration API document', () => {
  it('is the committed file (run `pnpm --filter @wansurvey/api build openapi:ext` after a change)', async () => {
    expect(await extOpenApiText()).toBe(readFileSync(EXT_OPENAPI_FILE, 'utf8'));
  });

  it('holds the integration API and nothing else, with an answer for each route', async () => {
    const doc = await extOpenApi();
    const paths = Object.keys(doc.paths);
    expect(paths.sort()).toEqual(
      [
        '/api/v1/ext/v1/audit-log',
        '/api/v1/ext/v1/projects',
        '/api/v1/ext/v1/projects/{projectId}/cases',
        '/api/v1/ext/v1/projects/{projectId}/interviews',
      ].sort(),
    );
    for (const p of paths) {
      const get = doc.paths[p]!.get!;
      expect(get.responses['200'], p).toMatchObject({
        content: { 'application/json': { schema: { type: 'object' } } },
      });
      expect(get.responses['401'], p).toMatchObject({
        content: { 'application/problem+json': { schema: { type: 'object' } } },
      });
    }
    const cases = doc.paths['/api/v1/ext/v1/projects/{projectId}/cases']!.get!;
    expect(
      (cases.parameters as { name: string; in: string }[]).map((x) => `${x.in}:${x.name}`),
    ).toEqual([
      'path:projectId',
      'query:after',
      'query:limit',
      'query:status',
      'query:personalData',
    ]);
  });
});
