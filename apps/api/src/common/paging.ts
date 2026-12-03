import { z } from 'zod';

/**
 * The deepest page an OFFSET-paged list serves. SQL Server reads and throws away every row
 * before the offset, so a request for page 1,000,000 scans the whole table; past this, a list is
 * narrowed by its filters instead (at the largest page size, 2,000,000 rows deep).
 */
export const MAX_PAGE = 10_000;

/** A 1-based `page` query parameter, at most MAX_PAGE. */
export const pageParam = () => z.coerce.number().int().min(1).max(MAX_PAGE).default(1);
