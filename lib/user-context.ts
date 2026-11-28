import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  SESSION_COOKIE_NAME,
  extractAuthenticatedUserId,
  hasValidApiSecret,
  normalizeEmail,
  parseSessionToken,
} from '@/lib/auth';

export interface TenantContext {
  userId: string | null;
  userEmail: string | null;
  userName: string | null;
  userRole: 'owner' | 'member';
  athleteProfileId: string;
  runningProfileId: string;
}

interface UserIdentity {
  id: string;
  email: string;
  name: string | null;
  role: 'owner' | 'member';
}

/**
 * Ensures an authenticated AppUser has an isolated AthleteProfile and RunningProfile.
 * When the Owner logs in for the first time after migration, any existing 'singleton'
 * profile and running profile are cleanly bound to the Owner's AppUser.
 */
export async function ensureProfilesForUser(user: UserIdentity): Promise<TenantContext> {
  let athleteProfile = await prisma.athleteProfile.findUnique({
    where: { userId: user.id },
    select: { id: true, displayName: true },
  });

  if (!athleteProfile && user.role === 'owner') {
    const legacySingleton = await prisma.athleteProfile.findUnique({
      where: { id: 'singleton' },
      select: { id: true, userId: true, displayName: true },
    });

    if (legacySingleton && (!legacySingleton.userId || legacySingleton.userId === user.id)) {
      athleteProfile = await prisma.athleteProfile.update({
        where: { id: 'singleton' },
        data: {
          userId: user.id,
          ...(!legacySingleton.displayName && user.name ? { displayName: user.name } : {}),
        },
        select: { id: true, displayName: true },
      });
    }
  }

  if (!athleteProfile) {
    athleteProfile = await prisma.athleteProfile.create({
      data: {
        userId: user.id,
        displayName: user.name || null,
        sessionDurationMin: 60,
      },
      select: { id: true, displayName: true },
    });
  }

  let runningProfile = await prisma.runningProfile.findUnique({
    where: { athleteProfileId: athleteProfile.id },
    select: { id: true },
  });

  if (!runningProfile && athleteProfile.id === 'singleton') {
    const legacyRunning = await prisma.runningProfile.findUnique({
      where: { id: 'singleton' },
      select: { id: true, athleteProfileId: true },
    });
    if (legacyRunning) {
      runningProfile = await prisma.runningProfile.update({
        where: { id: 'singleton' },
        data: { athleteProfileId: 'singleton' },
        select: { id: true },
      });
    } else {
      runningProfile = await prisma.runningProfile.create({
        data: {
          id: 'singleton',
          athleteProfileId: 'singleton',
        },
        select: { id: true },
      });
    }
  }

  if (!runningProfile) {
    runningProfile = await prisma.runningProfile.create({
      data: {
        athleteProfileId: athleteProfile.id,
      },
      select: { id: true },
    });
  }

  return {
    userId: user.id,
    userEmail: user.email,
    userName: user.name ?? athleteProfile.displayName ?? null,
    userRole: user.role,
    athleteProfileId: athleteProfile.id,
    runningProfileId: runningProfile.id,
  };
}

/**
 * Resolves the authenticated user & isolated tenant profiles for API Route Handlers.
 * Supports signed user-bound session cookies and server-to-server Bearer/x-internal-token calls
 * (optionally scoped via `x-user-email`, falling back to Owner or pre-bootstrap singleton).
 */
export async function resolveRequestTenant(
  request: Request | NextRequest
): Promise<TenantContext | null> {
  const cookieUserId = extractAuthenticatedUserId(request);
  if (cookieUserId && cookieUserId !== 'legacy') {
    const user = await prisma.appUser.findUnique({
      where: { id: cookieUserId },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });
    if (!user || !user.isActive) {
      return null;
    }
    return ensureProfilesForUser(user);
  }

  if (hasValidApiSecret(request)) {
    const headerEmail = request.headers.get('x-user-email');
    if (headerEmail && headerEmail.trim()) {
      const normalized = normalizeEmail(headerEmail);
      const targetUser = await prisma.appUser.findUnique({
        where: { email: normalized },
        select: { id: true, email: true, name: true, role: true, isActive: true },
      });
      if (!targetUser || !targetUser.isActive) {
        return null;
      }
      return ensureProfilesForUser(targetUser);
    }

    const ownerUser = await prisma.appUser.findFirst({
      where: { role: 'owner', isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, email: true, name: true, role: true },
    });
    if (ownerUser) {
      return ensureProfilesForUser(ownerUser);
    }

    // Pre-bootstrap compatibility (before first owner setup)
    await prisma.athleteProfile.upsert({
      where: { id: 'singleton' },
      update: {},
      create: { id: 'singleton', sessionDurationMin: 60 },
    });
    await prisma.runningProfile.upsert({
      where: { id: 'singleton' },
      update: { athleteProfileId: 'singleton' },
      create: { id: 'singleton', athleteProfileId: 'singleton' },
    });

    return {
      userId: null,
      userEmail: null,
      userName: null,
      userRole: 'owner',
      athleteProfileId: 'singleton',
      runningProfileId: 'singleton',
    };
  }

  return null;
}

/**
 * Resolves the authenticated user & isolated tenant profiles inside Next.js Server Components.
 */
export async function resolveServerComponentTenant(): Promise<TenantContext | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const parsed = parseSessionToken(token);
  if (!parsed.valid || parsed.userId === 'legacy') {
    return null;
  }

  const user = await prisma.appUser.findUnique({
    where: { id: parsed.userId },
    select: { id: true, email: true, name: true, role: true, isActive: true },
  });
  if (!user || !user.isActive) {
    return null;
  }

  return ensureProfilesForUser(user);
}
