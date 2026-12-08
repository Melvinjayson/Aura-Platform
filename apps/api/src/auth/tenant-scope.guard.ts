import { timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { TenantScopeSchema, type TenantScope } from '@aura/contracts';

function sameSecret(expected: string, presented: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(presented, 'utf8');
  // timingSafeEqual throws on length mismatch, which would leak the secret length.
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Resolves the tenant scope for a request.
 *
 * Two modes, both fail-closed:
 *   1. `AURA_API_TOKEN` set: the caller must send `Authorization: Bearer <token>` AND the scope
 *      headers. Use this for any shared or internet-reachable deployment.
 *   2. `AURA_API_TOKEN` unset: scope headers are trusted (local demo / test only). `main.ts`
 *      refuses to boot with this mode when `NODE_ENV=production`.
 *
 * The scope itself always comes from validated headers rather than a request body, so a body
 * field can never widen a tenant's reach.
 */
@Injectable()
export class TenantScopeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      tenantScope?: TenantScope;
    }>();

    const header = (name: string): string | undefined => {
      const val = req.headers[name];
      return Array.isArray(val) ? val[0] : val;
    };

    const expectedToken = process.env.AURA_API_TOKEN?.trim() ?? '';
    if (expectedToken.length > 0) {
      const authorization = header('authorization') ?? '';
      const presented = authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length).trim()
        : '';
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
