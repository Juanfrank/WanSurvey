import { sql } from 'kysely';

/**
 * Orders ties by the text of the id. Ids are UUIDv7, so their text order is their creation order,
 * which is the order a time-ordered key gives; SQL Server sorts a `uniqueidentifier` by its last six bytes
 * first, which says nothing about when a row was made.
 */
export const idOrder = sql`CAST(id AS char(36))`;

/**
 * The bytes of an id's text, in the order SQL Server compares a `uniqueidentifier`: the last six
 * first, then the fourth group, then the third, second and first groups, each of those three read
 * from its last byte (they are stored little-endian).
 */
const GUID_BYTES = [10, 11, 12, 13, 14, 15, 8, 9, 7, 6, 5, 4, 3, 2, 1, 0];

function guidKey(id: string): string {
  const h = id.toLowerCase().replace(/-/g, '');
  return GUID_BYTES.map((i) => h.slice(i * 2, i * 2 + 2)).join('');
}

/**
 * Compares two ids as SQL Server's `ORDER BY id` does: code that locks cases one at a time takes
 * them in the same order as the statements that lock several at once (`... ORDER BY id`), so the
 * two never wait for each other in a circle.
 */
export function compareIds(a: string, b: string): number {
  const x = guidKey(a);
  const y = guidKey(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
