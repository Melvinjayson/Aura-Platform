import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface SessionPayload {
  /** user id */
  sub: string;
  /** selected membership id; the server re-loads it on every request */
  mid: string;
  iat: number;
  exp: number;
}

export class SessionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionError';
  }
}

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function hmac(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(body).digest();
}

export function assertSessionSecret(secret: string | undefined): string {
  if (!secret || secret.trim().length < 32) {
    throw new Error('AURA_SESSION_SECRET must be at least 32 characters');
  }
  return secret.trim();
}

export function issueSession(
  params: { userId: string; membershipId: string },
  secret: string,
  now = Date.now(),
): { token: string; payload: SessionPayload } {
  const payload: SessionPayload = {
    sub: params.userId,
    mid: params.membershipId,
    iat: Math.floor(now / 1000),
    exp: Math.floor((now + SESSION_TTL_MS) / 1000),
  };
  const body = b64url(JSON.stringify(payload));
  const signature = hmac(secret, body).toString('base64url');
  return { token: `${body}.${signature}`, payload };
}

export function verifySession(
  token: string,
  secret: string,
  now = Date.now(),
): SessionPayload {
  const parts = token.split('.');
  if (parts.length !== 2) throw new SessionError('Malformed session token');
  const [body, signature] = parts as [string, string];
  if (!body || !signature) throw new SessionError('Malformed session token');

  const expected = hmac(secret, body);
  let presented: Buffer;
  try {
    presented = Buffer.from(signature, 'base64url');
  } catch {
    throw new SessionError('Malformed session token');
  }
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    throw new SessionError('Invalid session signature');
  }

  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
  } catch {
    throw new SessionError('Malformed session payload');
  }
  if (
    typeof payload.sub !== 'string' ||
    typeof payload.mid !== 'string' ||
    !Number.isInteger(payload.exp)
  ) {
    throw new SessionError('Malformed session payload');
  }
  const seconds = Math.floor(now / 1000);
  if (payload.exp <= seconds) throw new SessionError('Session expired');
  if (typeof payload.iat !== 'number' || payload.iat > seconds + 60) {
    throw new SessionError('Malformed session payload');
  }
  return payload;
}
