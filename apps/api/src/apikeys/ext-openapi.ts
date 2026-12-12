import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service.js';
import { Engine } from '../db/engine.js';
import { ExtController } from './ext.controller.js';

/** Where the integration API's document is kept, next to the API's package.json. */
export const EXT_OPENAPI_FILE = fileURLToPath(new URL('../../openapi.ext.json', import.meta.url));

/**
 * The integration API alone: its controller, with stand-ins for what it would call (the document
 * is read from the routes' decorators; nothing is called, and no database is needed).
 */
@Module({
  controllers: [ExtController],
  providers: [
    { provide: Engine, useValue: {} },
    { provide: AuditService, useValue: {} },
  ],
})
class ExtDocModule {}

/**
 * The OpenAPI document of the integration API, version 1 (`/api/v1/ext/v1`), and nothing else
 * of the application. Its version is the API's (`1`), not the product's, so the file changes
 * only when the API does: CI compares it with the base branch's (`oasdiff breaking`).
 */
export async function extOpenApi(): Promise<OpenAPIObject> {
  const app = await NestFactory.create(ExtDocModule, { logger: false, abortOnError: false });
  try {
    app.setGlobalPrefix('api/v1');
    const config = new DocumentBuilder()
      .setTitle('WanSurvey integration API')
      .setVersion('1')
      .setDescription(
        'Read only, authenticated by a key (`Authorization: Bearer wsk_…`). Errors are problem ' +
          'details (RFC 9457). The shapes only grow within v1: see docs/integration-api.md.',
      )
      .addBearerAuth({
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'wsk_<12 hex>_<43 characters>',
        description: 'An API key, made in Administration → API keys',
      })
      .build();
    return SwaggerModule.createDocument(app, config);
  } finally {
    await app.close();
  }
}

/** The document as the file holds it: two-space JSON and a final newline. */
export const extOpenApiText = async () => `${JSON.stringify(await extOpenApi(), null, 2)}\n`;

// `pnpm --filter @wansurvey/api openapi:ext` (after the build): writes the file.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(EXT_OPENAPI_FILE, await extOpenApiText());
  console.log(`Wrote ${EXT_OPENAPI_FILE}`);
}
