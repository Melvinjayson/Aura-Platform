import type { TenantScope } from '@aura/contracts';

export class TenantIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantIsolationError';
  }
}

export function assertTenantScope(
  caller: TenantScope,
  resource: { tenantId: string; workspaceId: string },
): void {
  if (caller.tenantId !== resource.tenantId || caller.workspaceId !== resource.workspaceId) {
    throw new TenantIsolationError(
      `Cross-tenant/workspace access denied (${caller.tenantId}/${caller.workspaceId} != ${resource.tenantId}/${resource.workspaceId})`,
    );
  }
}
