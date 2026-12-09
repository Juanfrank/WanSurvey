import { Inject, Injectable } from '@nestjs/common';
import type { AuditEntry } from '../audit/audit.service.js';
import { isUuid } from '../db/common.js';
import { Tenancy } from '../tenants/tenancy.js';
import { AUTH_REPO, type AuthRepo, type TokenPurpose } from './auth-repo.js';
import { linkInvalid } from './auth-credentials.js';

/** What the sign-in, invitation and reset flows share about an account. */
@Injectable()
export class AuthAccounts {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly tenancy: Tenancy,
  ) {}

  /**
   * Single-tenant mode: an account with no membership (of any status) in the served organisation
   * is, here, no account at all: no sign-in, no lock or its notice, no reset e-mail. Accounts are
   * global, but one only of closed organisations must not be reached through this installation.
   */
  async reachable(userId: string): Promise<boolean> {
    if (!this.tenancy.single) return true;
    // Fenced: lists only the served organisation.
    return (await this.repo.userTenants(userId, true)).length > 0;
  }

  /** Records an account-level event in every organisation the user belongs to. */
  async auditEverywhere(userId: string, entry: AuditEntry) {
    for (const t of await this.repo.userTenants(userId, true)) {
      await this.repo.inTenant(t.id, (x) => x.audit(entry));
    }
  }

  /** Looks a token up without using it, to learn whose and which organisation's it is. */
  async peekToken(raw: string, purpose: TokenPurpose) {
    const row = await this.repo.peekToken(raw, purpose);
    if (!row || !isUuid(row.userId)) throw linkInvalid();
    return row;
  }
}
