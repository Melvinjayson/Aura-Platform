import { and, count, eq } from 'drizzle-orm';
import type {
  CreateUserWithWorkspaceParams,
  IdentityRepository,
  MembershipRecord,
  MembershipRole,
  UserRecord,
  UserWithSecret,
} from '@aura/domain';
import * as schema from './schema.js';
import type { AuraDb } from './repositories.js';

type UserRow = typeof schema.users.$inferSelect;
type MembershipRow = typeof schema.tenantMemberships.$inferSelect;

function toUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    status: row.status === 'disabled' ? 'disabled' : 'active',
    createdAt: row.createdAt.toISOString(),
  };
}

function toMembership(row: MembershipRow): MembershipRecord {
  return {
    id: row.id,
    userId: row.userId,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    role: row.role as MembershipRole,
    createdAt: row.createdAt.toISOString(),
  };
}

export class DrizzleIdentityRepository implements IdentityRepository {
  constructor(private readonly db: AuraDb) {}

  async countUsers(): Promise<number> {
    const [row] = await this.db.select({ value: count() }).from(schema.users);
    return Number(row?.value ?? 0);
  }

  async findUserByEmail(email: string): Promise<UserWithSecret | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email.trim().toLowerCase()))
      .limit(1);
    return row ? { ...toUser(row), passwordHash: row.passwordHash } : null;
  }

  async getUser(userId: string): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    return row ? toUser(row) : null;
  }

  async getMembership(membershipId: string): Promise<MembershipRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.tenantMemberships)
      .where(eq(schema.tenantMemberships.id, membershipId))
      .limit(1);
    return row ? toMembership(row) : null;
  }

  async findMembership(
    userId: string,
    tenantId: string,
    workspaceId: string,
  ): Promise<MembershipRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.tenantMemberships)
      .where(
        and(
          eq(schema.tenantMemberships.userId, userId),
          eq(schema.tenantMemberships.tenantId, tenantId),
          eq(schema.tenantMemberships.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    return row ? toMembership(row) : null;
  }

  async listMemberships(userId: string): Promise<MembershipRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.tenantMemberships)
      .where(eq(schema.tenantMemberships.userId, userId))
      .orderBy(schema.tenantMemberships.createdAt);
    return rows.map(toMembership);
  }

  async createUserWithWorkspace(
    params: CreateUserWithWorkspaceParams,
  ): Promise<{ user: UserRecord; membership: MembershipRecord }> {
    const email = params.email.trim().toLowerCase();
    return await this.db.transaction(async (tx) => {
      const [userRow] = await tx
        .insert(schema.users)
        .values({
          email,
          passwordHash: params.passwordHash,
          displayName: params.displayName,
        })
        .returning();
      const [membershipRow] = await tx
        .insert(schema.tenantMemberships)
        .values({
          userId: userRow!.id,
          tenantId: params.tenantId,
          workspaceId: params.workspaceId,
          role: params.role,
        })
        .returning();
      return { user: toUser(userRow!), membership: toMembership(membershipRow!) };
    });
  }
}
