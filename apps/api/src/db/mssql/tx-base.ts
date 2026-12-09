import type { MssqlTx } from './database.js';

/**
 * What every repository transaction wrapper holds: the open database transaction and the tenant
 * it runs for (empty where there is none). Subclasses read them as `this.tx` and `this.tenantId`.
 */
export abstract class MssqlTxBase {
  constructor(
    protected readonly tx: MssqlTx,
    protected readonly tenantId: string,
  ) {}
}
