import { timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { TenantScopeSchema, type TenantScope } from '@aura/contracts';
import type { UserRecord } from '@aura/domain';
import { PlatformServices } from '../core/platform-services.js';
import { bearerToken, resolveAuthMode } from './auth-mode.js';
import { verifySession } from './session.js';

function sameSecret(expected: string, presented: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');
  // timingSafeEqual throws on length mismatch, which would leak the secret length.
  return a.length === b.length && timingSafeEqual(a, b);
}

interface RequestWithScope {
  headers: Record<string, string | string[] | undefined>;
  tenantScope?: TenantScope;
  authUser?: UserRecord;
}

/**
 * Resolves the tenant scope for a request.
 *
 * Modes, in order of trust:
 *   1. `AURA_SESSION_SECRET` set: a signed session token names a user and a membership. The scope
 *      is loaded from `tenant_memberships` on every request; tenant/workspace request headers are
 *      ignored, so a caller cannot choose a tenant by editing the request.
 *   2. `AURA_API_TOKEN` set: the caller presents a shared token and scope headers. Demo only.
 *   3. Neither set: scope headers are trusted. Local test only; production boot refuses both 2 and 3.
 */
@Injectable()
export class TenantScopeGuard implements CanActivate {
  constructor(private readonly services: PlatformServices) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithScope>();
    const header = (name: string): string | undefined => {
      const val = req.headers[name];
      return Array.isArray(val) ? val[0] : val;
    };

    const mode = resolveAuthMode();

    if (mode === 'session') {
      const secret = process.env.AURA_SESSION_SECRET ?? '';
      const token = bearerToken(header('authorization'));
      if (!token) throw new UnauthorizedException('Missing session token');

      let payload;
      try {
        payload = verifySession(token, secret);
      } catch {
        throw new UnauthorizedException('Invalid or expired session');
      }

      const user = await this.services.identity.getUser(payload.sub);
      if (!user || user.status !== 'active') {
        throw new UnauthorizedException('Invalid or expired session');
      }
      const membership = await this.services.identity.getMembership(payload.mid);
      if (!membership || membership.userId !== user.id) {
        // A deleted or reassigned membership must not keep working until the token expires.
        throw new UnauthorizedException('Invalid or expired session');
      }

      req.authUser = user;
      req.tenantScope = TenantScopeSchema.parse({
        tenantId: membership.tenantId,
        workspaceId: membership.workspaceId,
        userId: user.id,
        role: membership.role,
      });
      return true;
    }

    const expectedToken = process.env.AURA_API_TOKEN?.trim() ?? '';
    if (mode === 'token') {
      const presented = bearerToken(header('authorization'));
      if (presented.length === 0 || !sameSecret(expectedToken, presented)) {
        throw new UnauthorizedException('Missing or invalid API token');
      }
    }

    const parsed = TenantScopeSchema.safeParse({
      tenantId: header('x-aura-tenant-id'),
      workspaceId: header('x-aura-workspace-id'),
      userId: header('x-aura-user-id'),
      role: header('x-aura-role') ?? 'member',
    });

    if (!parsed.success) {
      throw new UnauthorizedException('Missing or invalid tenant/workspace scope headers');
    }

    req.tenantScope = parsed.data;
    return true;
  }
}

export const CurrentScope = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): TenantScope => {
    const req = ctx.switchToHttp().getRequest<{ tenantScope?: TenantScope }>();
    if (!req.tenantScope) {
      throw new UnauthorizedException('Tenant scope not resolved');
    }
    return req.tenantScope;
  },
);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): UserRecord => {
    const req = ctx.switchToHttp().getRequest<{ authUser?: UserRecord }>();
    if (!req.authUser) {
      throw new UnauthorizedException('Authenticated user not resolved');
    }
    return req.authUser;
  },
);
