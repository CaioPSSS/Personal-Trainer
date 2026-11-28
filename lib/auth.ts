import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';

export const SESSION_COOKIE_NAME = 'pt_session';
export const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

const SESSION_TOKEN_VERSION = 'v2';
const SESSION_TOKEN_PARTS = 6;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, buf) => {
        if (err) reject(err);
        else resolve(buf);
      }
    );
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPasswordHash(password: string, storedHash: string): Promise<boolean> {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!/^[a-f0-9]{32}$/i.test(salt) || !/^[a-f0-9]{128}$/i.test(expectedHex)) {
    return false;
  }

  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, buf) => {
        if (err) reject(err);
        else resolve(buf);
      }
    );
  });

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

/**
 * Constant-time equality comparison using SHA-256 digests so lengths never leak.
 */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getSessionSigningKey(): Buffer | null {
  const raw = [
    process.env.SESSION_SECRET,
    process.env.APP_PASSWORD,
    process.env.INTERNAL_API_SECRET,
    process.env.CRON_SECRET,
  ]
    .map((v) => v?.trim())
    .find((v): v is string => Boolean(v && v.length > 0));

  if (!raw) return null;
  return crypto.createHmac('sha256', raw).update('pt-session-key-v1').digest();
}

export function getConfiguredApiTokens(): string[] {
  const rawTokens = [
    process.env.INTERNAL_API_SECRET,
    process.env.CRON_SECRET,
    process.env.ECOSYSTEM_SYNC_SECRET,
    process.env.APP_PASSWORD,
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v && v.length > 0));

  return Array.from(new Set(rawTokens));
}

export function isAuthConfigured(): boolean {
  return Boolean(getSessionSigningKey() || getConfiguredApiTokens().length > 0);
}

export function verifyLoginPassword(password: string): boolean {
  if (typeof password !== 'string' || password.length === 0) return false;
  const candidates = [process.env.APP_PASSWORD, process.env.INTERNAL_API_SECRET]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v && v.length > 0));

  for (const candidate of candidates) {
    if (safeEqual(password, candidate)) {
      return true;
    }
  }
  return false;
}

export function createSessionToken(
  userId = 'legacy',
  nowSec = Math.floor(Date.now() / 1000)
): string {
  const key = getSessionSigningKey();
  if (!key) {
    throw new Error('Authentication secret is not configured on the server.');
  }
  if (!userId || typeof userId !== 'string') {
    throw new Error('User ID is required to create a session token.');
  }

  const issuedAt = Math.floor(nowSec);
  const expiresAt = issuedAt + SESSION_MAX_AGE_SEC;
  const nonce = crypto.randomBytes(16).toString('hex');
  const userIdB64 = Buffer.from(userId, 'utf8').toString('base64url');
  const payload = `${SESSION_TOKEN_VERSION}.${userIdB64}.${issuedAt}.${expiresAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', key).update(payload).digest('hex');

  return `${payload}.${sig}`;
}

export function parseSessionToken(
  token: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000)
): { valid: true; userId: string } | { valid: false } {
  if (!token || typeof token !== 'string') return { valid: false };

  const key = getSessionSigningKey();
  if (!key) return { valid: false };

  const parts = token.split('.');
  if (parts.length !== SESSION_TOKEN_PARTS) return { valid: false };

  const [version, userIdB64, issuedAtRaw, expiresAtRaw, nonce, sig] = parts;
  if (version !== SESSION_TOKEN_VERSION) return { valid: false };
  if (!/^[A-Za-z0-9_-]+$/.test(userIdB64)) return { valid: false };
  if (!/^\d+$/.test(issuedAtRaw) || !/^\d+$/.test(expiresAtRaw)) return { valid: false };
  if (!/^[a-f0-9]{32}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(sig)) return { valid: false };

  let userId = '';
  try {
    userId = Buffer.from(userIdB64, 'base64url').toString('utf8');
  } catch {
    return { valid: false };
  }
  if (!userId) return { valid: false };

  const issuedAt = Number(issuedAtRaw);
  const expiresAt = Number(expiresAtRaw);
  if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)) return { valid: false };
  if (nowSec > expiresAt || issuedAt > nowSec + 60) return { valid: false };

  const payload = `${version}.${userIdB64}.${issuedAtRaw}.${expiresAtRaw}.${nonce}`;
  const expectedSig = crypto.createHmac('sha256', key).update(payload).digest('hex');

  if (!safeEqual(sig, expectedSig)) return { valid: false };
  return { valid: true, userId };
}

export function verifySessionToken(
  token: string | null | undefined,
  nowSec = Math.floor(Date.now() / 1000)
): boolean {
  return parseSessionToken(token, nowSec).valid;
}

export function extractCookie(request: Request | NextRequest, name: string): string | null {
  if ('cookies' in request && request.cookies && typeof request.cookies.get === 'function') {
    const cookieVal = request.cookies.get(name)?.value;
    if (cookieVal) return cookieVal;
  }

  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      const rawVal = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }

  return null;
}

/**
 * Defense-in-depth CSRF check for cookie-authenticated mutations.
 * Never grants auth; only denies non-safe requests sent cross-site.
 */
function isCrossSiteMutation(request: Request | NextRequest): boolean {
  const method = (request.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return false;
  }

  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
    return true;
  }

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const allowedHosts = [
        request.headers.get('x-forwarded-host'),
        request.headers.get('host'),
      ]
        .filter((h): h is string => Boolean(h && h.trim().length > 0))
        .map((h) => h.split(',')[0].trim().toLowerCase());

      if (allowedHosts.length > 0 && !allowedHosts.includes(originHost)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  return false;
}

export function hasValidApiSecret(request: Request | NextRequest): boolean {
  const apiTokens = getConfiguredApiTokens();
  const authHeader = request.headers.get('authorization');
  const bearerMatch = authHeader?.match(/^Bearer\s+(.+)$/i);
  const bearerToken = bearerMatch?.[1]?.trim() || '';
  const internalToken = request.headers.get('x-internal-token')?.trim() || '';

  if (apiTokens.length > 0) {
    for (const expected of apiTokens) {
      if ((bearerToken && safeEqual(bearerToken, expected)) || (internalToken && safeEqual(internalToken, expected))) {
        return true;
      }
    }
  }
  return false;
}

export function extractAuthenticatedUserId(request: Request | NextRequest): string | null {
  const sessionToken = extractCookie(request, SESSION_COOKIE_NAME);
  if (!sessionToken) return null;
  const parsed = parseSessionToken(sessionToken);
  if (!parsed.valid || isCrossSiteMutation(request)) {
    return null;
  }
  return parsed.userId;
}

export function isAuthorized(request: Request | NextRequest): boolean {
  if (hasValidApiSecret(request)) {
    return true;
  }
  return extractAuthenticatedUserId(request) !== null;
}

function getCalendarFeedSigningKey(): Buffer | null {
  const feedSecret = process.env.CALENDAR_FEED_SECRET?.trim();
  return feedSecret
    ? crypto.createHash('sha256').update(feedSecret, 'utf8').digest()
    : getSessionSigningKey();
}

export function createCalendarFeedToken(athleteProfileId = 'singleton'): string | null {
  const key = getCalendarFeedSigningKey();
  if (!key || !athleteProfileId) return null;
  const profileB64 = Buffer.from(athleteProfileId, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', key)
    .update(`pt-calendar-ics-feed-v2:${profileB64}`)
    .digest('hex');
  return `v2.${profileB64}.${sig}`;
}

export function resolveCalendarFeedAthleteId(token: string | null | undefined): string | null {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  const key = getCalendarFeedSigningKey();
  if (!key) return null;

  if (trimmed.startsWith('v2.')) {
    const parts = trimmed.split('.');
    if (parts.length !== 3) return null;
    const [, profileB64, sig] = parts;
    if (!/^[A-Za-z0-9_-]+$/.test(profileB64) || !/^[a-f0-9]{64}$/i.test(sig)) {
      return null;
    }
    const expectedSig = crypto
      .createHmac('sha256', key)
      .update(`pt-calendar-ics-feed-v2:${profileB64}`)
      .digest('hex');
    if (!safeEqual(sig, expectedSig)) return null;
    try {
      const decoded = Buffer.from(profileB64, 'base64url').toString('utf8');
      return decoded || null;
    } catch {
      return null;
    }
  }

  // Legacy v1 token compatibility maps to the migrated owner ('singleton') profile
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    const expectedLegacy = crypto
      .createHmac('sha256', key)
      .update('pt-calendar-ics-feed-v1')
      .digest('hex');
    if (safeEqual(trimmed, expectedLegacy)) {
      return 'singleton';
    }
  }

  return null;
}

export function verifyCalendarFeedToken(token: string | null | undefined): boolean {
  return resolveCalendarFeedAthleteId(token) !== null;
}

export function unauthorizedResponse(): Response {
  return Response.json({ error: 'Unauthorized' }, { status: 401 });
}

export function getSessionCookieOptions(maxAge = SESSION_MAX_AGE_SEC) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge,
  };
}
