export type MembershipRole = 'owner' | 'admin' | 'member' | 'viewer';

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
  createdAt: string;
}

export interface UserWithSecret extends UserRecord {
  passwordHash: string;
}

export interface MembershipRecord {
  id: string;
  userId: string;
  tenantId: string;
  workspaceId: string;
  role: MembershipRole;
  createdAt: string;
}

export interface CreateUserWithWorkspaceParams {
  email: string;
  passwordHash: string;
  displayName: string;
  tenantId: string;
  workspaceId: string;
  role: MembershipRole;
}

/**
 * Server-side identity and membership authority.
 *
 * Scope is always derived from a membership row, never from a request header or body. That is the
 * property that makes a caller unable to choose a tenant by editing an HTTP request.
 */
export interface IdentityRepository {
  /** Used to allow first-run bootstrap registration without leaving sign-up permanently open. */
  countUsers(): Promise<number>;
  findUserByEmail(email: string): Promise<UserWithSecret | null>;
  getUser(userId: string): Promise<UserRecord | null>;
  getMembership(membershipId: string): Promise<MembershipRecord | null>;
  findMembership(
    userId: string,
    tenantId: string,
    workspaceId: string,
  ): Promise<MembershipRecord | null>;
  listMemberships(userId: string): Promise<MembershipRecord[]>;
  createUserWithWorkspace(
    params: CreateUserWithWorkspaceParams,
  ): Promise<{ user: UserRecord; membership: MembershipRecord }>;
}
