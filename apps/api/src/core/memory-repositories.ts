import { randomUUID } from 'node:crypto';
import type { TenantScope } from '@aura/contracts';
import type {
  CreateUserWithWorkspaceParams,
  FinanceApprovalRecord,
  FinanceBriefRecord,
  FinanceBriefRepository,
  IdentityRepository,
  MembershipRecord,
  UserRecord,
  UserWithSecret,
} from '@aura/domain';

function briefKey(scope: TenantScope, briefId: string): string {
  return `${scope.tenantId}\u0000${scope.workspaceId}\u0000${briefId}`;
}

/** Test/dev storage with the same isolation semantics as the SQL implementation. */
export class InMemoryIdentityRepository implements IdentityRepository {
  private readonly users = new Map<string, UserWithSecret>();
  private readonly memberships = new Map<string, MembershipRecord>();

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async findUserByEmail(email: string): Promise<UserWithSecret | null> {
    const needle = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === needle) return user;
    }
    return null;
  }

  async getUser(userId: string): Promise<UserRecord | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    const { passwordHash: _passwordHash, ...record } = user;
    return record;
  }

  async getMembership(membershipId: string): Promise<MembershipRecord | null> {
    return this.memberships.get(membershipId) ?? null;
  }

  async findMembership(
    userId: string,
    tenantId: string,
    workspaceId: string,
  ): Promise<MembershipRecord | null> {
    for (const membership of this.memberships.values()) {
      if (
        membership.userId === userId &&
        membership.tenantId === tenantId &&
        membership.workspaceId === workspaceId
      ) {
        return membership;
      }
    }
    return null;
  }

  async listMemberships(userId: string): Promise<MembershipRecord[]> {
    return Array.from(this.memberships.values())
      .filter((membership) => membership.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  async createUserWithWorkspace(
    params: CreateUserWithWorkspaceParams,
  ): Promise<{ user: UserRecord; membership: MembershipRecord }> {
    const now = new Date().toISOString();
    const user: UserWithSecret = {
      id: randomUUID(),
      email: params.email.trim().toLowerCase(),
      displayName: params.displayName,
      passwordHash: params.passwordHash,
      status: 'active',
      createdAt: now,
    };
    const membership: MembershipRecord = {
      id: randomUUID(),
      userId: user.id,
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      role: params.role,
      createdAt: now,
    };
    this.users.set(user.id, user);
    this.memberships.set(membership.id, membership);
    const { passwordHash: _passwordHash, ...record } = user;
    return { user: record, membership };
  }
}

export class InMemoryFinanceBriefRepository implements FinanceBriefRepository {
  private readonly briefs = new Map<string, FinanceBriefRecord>();
  private readonly approvals: Array<{ scope: TenantScope; record: FinanceApprovalRecord }> = [];

  async saveBrief(
    scope: TenantScope,
    record: FinanceBriefRecord,
  ): Promise<{ created: boolean; record: FinanceBriefRecord }> {
    const key = briefKey(scope, record.brief_id);
    const existing = this.briefs.get(key);
    if (existing) return { created: false, record: existing };
    this.briefs.set(key, record);
    return { created: true, record };
  }

  async getBrief(scope: TenantScope, briefId: string): Promise<FinanceBriefRecord | null> {
    return this.briefs.get(briefKey(scope, briefId)) ?? null;
  }

  async listBriefs(scope: TenantScope, limit = 50): Promise<FinanceBriefRecord[]> {
    return Array.from(this.briefs.values())
      .filter((brief) => brief.tenant_id === scope.tenantId && brief.workspace_id === scope.workspaceId)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit);
  }

  async appendApproval(scope: TenantScope, record: FinanceApprovalRecord): Promise<void> {
    this.approvals.push({ scope: { ...scope }, record });
  }

  async listApprovals(scope: TenantScope, briefId: string): Promise<FinanceApprovalRecord[]> {
    return this.approvals
      .filter(
        (item) =>
          item.scope.tenantId === scope.tenantId &&
          item.scope.workspaceId === scope.workspaceId &&
          item.record.brief_id === briefId,
      )
      .map((item) => item.record)
      .sort((a, b) => a.sequence - b.sequence);
  }
}
