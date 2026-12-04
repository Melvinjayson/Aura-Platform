import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { TenantScopeSchema, type TenantScope } from '@aura/contracts';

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
