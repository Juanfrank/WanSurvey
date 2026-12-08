import { sql } from 'kysely';
import { must } from '@wansurvey/schema';
import { createOwnerDb } from './owner-schema.js';

/**
 * Plain SQL with `?` placeholders on an owner connection, for the browser tests' setup and
 * checks (`apps/web/e2e/db.ts`). Not used by the application.
 */
export function openRaw(url: string) {
  const db = createOwnerDb<Record<string, never>>(url, { max: 1 });
  return {
    async query(text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
      const parts = text.split('?');
      if (parts.length - 1 !== params.length) throw new Error('placeholders and values differ');
      let q = sql.raw(must(parts[0], 'the text before the first placeholder'));
      for (const [i, part] of parts.slice(1).entries()) q = sql`${q}${params[i]}${sql.raw(part)}`;
      const res = (await q.execute(db)) as { rows?: Record<string, unknown>[] };
      return res.rows ?? [];
    },
    end: () => db.destroy(),
  };
}
