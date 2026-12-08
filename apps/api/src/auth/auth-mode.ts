export type AuthMode = 'session' | 'token' | 'header';

/**
 * Resolves how callers are authenticated.
 *
 * `session` is the only mode where the tenant is derived from a server-side membership row, and
 * therefore the only mode safe for external access. `token`/`header` exist for local demos and the
 * existing test suite; they still allow a caller to name a tenant, so `main.ts` refuses to boot
 * with them in production.
 */
export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  if ((env.AURA_SESSION_SECRET ?? '').length > 0) return 'session';
  if ((env.AURA_API_TOKEN ?? '').trim().length > 0) return 'token';
  return 'header';
}

export function bearerToken(headerValue: string | undefined): string {
  if (!headerValue || !headerValue.startsWith('Bearer ')) return '';
  return headerValue.slice('Bearer '.length).trim();
}
