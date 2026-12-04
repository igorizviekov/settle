import { jwtVerify, SignJWT } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { errors } from './errors.js';

/**
 * Simulated identity: sign-in by email issues a stateless, signed session token.
 * Any API replica can verify it with the shared secret, so no session store or sticky sessions.
 * Swapping in a real identity provider only changes this file.
 */
export const SESSION_COOKIE = 'settle_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const key = new TextEncoder().encode(config.SESSION_SECRET);

export async function signSession(customerId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(customerId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(key);
}

export async function verifySession(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key, { algorithms: ['HS256'] });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

export async function setSessionCookie(reply: FastifyReply, customerId: string): Promise<void> {
  reply.setCookie(SESSION_COOKIE, await signSession(customerId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** The signed-in customer's id, or 401. Every order route goes through this. */
export async function requireCustomerId(request: FastifyRequest): Promise<string> {
  const customerId = await verifySession(request.cookies[SESSION_COOKIE]);
  if (!customerId) throw errors.unauthenticated();
  return customerId;
}
