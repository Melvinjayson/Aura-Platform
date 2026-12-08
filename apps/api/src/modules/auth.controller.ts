import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Ip,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { KeySchema, type TenantScope } from '@aura/contracts';
import type { MembershipRecord, UserRecord } from '@aura/domain';
import { CurrentScope, CurrentUser, TenantScopeGuard } from '../auth/tenant-scope.guard.js';
import { resolveAuthMode } from '../auth/auth-mode.js';
import { PasswordError, hashPassword, verifyPassword } from '../auth/password.js';
import { SESSION_TTL_MS, assertSessionSecret, issueSession } from '../auth/session.js';
import { PlatformServices } from '../core/platform-services.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
// A real scrypt hash verified on unknown-email attempts, so a miss costs the same as a wrong
// password and response timing does not reveal which accounts exist.
const DUMMY_PASSWORD_HASH =
  'scrypt$16384$8$1$414182bd82a0d8923f2d06918110aa46$230944c83bd195267601e53ef9ee12e48b6ee3ddb9d28c467d881422619da23a405eacd3f015e4bc7303ff32b25f0b6eab49349d55aac21e4a7b8a70c54b8953';

/** Single-instance brute-force guard; a shared store belongs here when the preview scales out. */
class LoginThrottle {
  private readonly attempts = new Map<string, number[]>();

  check(key: string, now = Date.now()): void {
    const recent = (this.attempts.get(key) ?? []).filter((at) => now - at < ATTEMPT_WINDOW_MS);
    this.attempts.set(key, recent);
    if (recent.length >= MAX_ATTEMPTS) {
      throw new ForbiddenException('Too many failed sign-in attempts; try again later');
    }
  }

  fail(key: string, now = Date.now()): void {
    const recent = (this.attempts.get(key) ?? []).filter((at) => now - at < ATTEMPT_WINDOW_MS);
    recent.push(now);
    this.attempts.set(key, recent);
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }
}

interface AuthBody {
  email?: unknown;
  password?: unknown;
  displayName?: unknown;
  tenantId?: unknown;
  workspaceId?: unknown;
  membershipId?: unknown;
}

function requireEmail(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('email is required');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    throw new BadRequestException('email must be a valid address');
  }
  return email;
}

function requirePassword(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('password is required');
  if (value.length < 12 || value.length > 512) {
    throw new BadRequestException('password must be 12–512 characters');
  }
  return value;
}

function keyOrDefault(value: unknown, fallback: string, field: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = KeySchema.safeParse(value);
  if (!parsed.success) throw new BadRequestException(`${field} is not a valid identifier`);
  return parsed.data;
}

function defaultTenant(email: string): string {
  const domain = email.split('@')[1] ?? 'private';
  return `tenant-${domain.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 100)}`;
}

@Controller('v1/auth')
export class AuthController {
  private readonly throttle = new LoginThrottle();

  constructor(private readonly services: PlatformServices) {}

  @Get('status')
  async status() {
    return {
      authMode: resolveAuthMode(),
      registrationEnabled: await this.registrationEnabled(),
      minPasswordLength: 12,
    };
  }

  @Post('register')
  async register(
    @Body() rawBody: AuthBody,
    @Headers('x-aura-registration-token') registrationToken: string | undefined,
    @Ip() ip: string,
  ) {
    this.assertSessionMode();
    if (!(await this.registrationEnabled())) {
      throw new ForbiddenException('Registration is closed');
    }
    const required = process.env.AURA_REGISTRATION_TOKEN?.trim();
    if (required && registrationToken !== required) {
      throw new ForbiddenException('Invalid registration token');
    }

    const email = requireEmail(rawBody?.email);
    const password = requirePassword(rawBody?.password);
    const displayName =
      typeof rawBody?.displayName === 'string' && rawBody.displayName.trim().length > 0
        ? rawBody.displayName.trim().slice(0, 120)
        : email.split('@')[0]!;

    let passwordHash: string;
    try {
      passwordHash = await hashPassword(password);
    } catch (err) {
      if (err instanceof PasswordError) throw new BadRequestException(err.message);
      throw err;
    }

    const tenantId = keyOrDefault(rawBody?.tenantId, defaultTenant(email), 'tenantId');
    const workspaceId = keyOrDefault(rawBody?.workspaceId, 'main', 'workspaceId');

    if (await this.services.identity.findUserByEmail(email)) {
      throw new BadRequestException('An account with that email already exists');
    }

    const { user, membership } = await this.services.identity.createUserWithWorkspace({
      email,
      passwordHash,
      displayName,
      tenantId,
      workspaceId,
      role: 'owner',
    });
    this.throttle.clear(`${ip}:${email}`);
    return this.sessionResponse(user, membership);
  }

  // Sign-in returns a session, it does not create a resource, so 200 rather than POST's default 201.
  @Post('login')
  @HttpCode(200)
  async login(@Body() rawBody: AuthBody, @Ip() ip: string) {
    this.assertSessionMode();
    const email = requireEmail(rawBody?.email);
    const password = requirePassword(rawBody?.password);
    const key = `${ip}:${email}`;
    this.throttle.check(key);

    const found = await this.services.identity.findUserByEmail(email);
    const matches = await verifyPassword(password, found?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!found || !matches || found.status !== 'active') {
      this.throttle.fail(key);
      throw new UnauthorizedException('Invalid email or password');
    }

    const memberships = await this.services.identity.listMemberships(found.id);
    if (memberships.length === 0) {
      this.throttle.fail(key);
      throw new ForbiddenException('Account has no workspace membership');
    }
    const requested =
      typeof rawBody?.membershipId === 'string'
        ? memberships.find((membership) => membership.id === rawBody.membershipId)
        : undefined;
    if (rawBody?.membershipId !== undefined && !requested) {
      this.throttle.fail(key);
      throw new ForbiddenException('Account is not a member of that workspace');
    }

    this.throttle.clear(key);
    const { passwordHash: _passwordHash, ...user } = found;
    return this.sessionResponse(user, requested ?? memberships[0]!);
  }

  @Get('me')
  @UseGuards(TenantScopeGuard)
  async me(@CurrentUser() user: UserRecord, @CurrentScope() scope: TenantScope) {
    return {
      user,
      scope,
      memberships: await this.services.identity.listMemberships(user.id),
    };
  }

  @Post('memberships/:membershipId/select')
  @HttpCode(200)
  @UseGuards(TenantScopeGuard)
  async selectMembership(
    @CurrentUser() user: UserRecord,
    @Param('membershipId') membershipId: string,
  ) {
    this.assertSessionMode();
    const membership = await this.services.identity.getMembership(membershipId);
    if (!membership || membership.userId !== user.id) {
      // 404 rather than 403: another tenant's membership id must not be confirmed to exist.
      throw new NotFoundException('Membership not found');
    }
    return this.sessionResponse(user, membership);
  }

  private async registrationEnabled(): Promise<boolean> {
    if (process.env.AURA_ALLOW_REGISTRATION === '0') return false;
    if (process.env.AURA_ALLOW_REGISTRATION === '1') return true;
    // Default closed once an account exists: first-run bootstrap without permanent open sign-up.
    return (await this.services.identity.countUsers()) === 0;
  }

  private assertSessionMode(): void {
    if (resolveAuthMode() !== 'session') {
      throw new BadRequestException('Session authentication is not configured');
    }
  }

  private sessionResponse(user: UserRecord, membership: MembershipRecord) {
    const secret = assertSessionSecret(process.env.AURA_SESSION_SECRET);
    const session = issueSession(
      { userId: user.id, membershipId: membership.id },
      secret,
    );
    return {
      token: session.token,
      tokenType: 'Bearer' as const,
      expiresInSeconds: Math.floor(SESSION_TTL_MS / 1000),
      scope: {
        tenantId: membership.tenantId,
        workspaceId: membership.workspaceId,
        userId: user.id,
        role: membership.role,
      },
      user,
      membership,
    };
  }
}
