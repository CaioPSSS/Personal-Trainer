import { prisma } from '@/lib/prisma';
import SettingsClient from '@/app/components/SettingsClient';
import { STRAVA_CONFIG } from '@/lib/strava/client';
import { redirect } from 'next/navigation';
import { resolveServerComponentTenant } from '@/lib/user-context';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const tenant = await resolveServerComponentTenant();
  if (!tenant || !tenant.userId) {
    redirect('/login');
  }

  let athleteProfile = null;
  let runningProfile = null;
  let stravaIntegration = null;
  let managedUsers: Array<{
    id: string;
    email: string;
    name: string | null;
    role: 'owner' | 'member';
    isActive: boolean;
    createdAt: string;
  }> = [];

  try {
    const [athlete, running, strava, users] = await Promise.all([
      prisma.athleteProfile.findUnique({
        where: { id: tenant.athleteProfileId },
      }),
      prisma.runningProfile.findUnique({
        where: { id: tenant.runningProfileId },
      }),
      prisma.stravaIntegration.findUnique({
        where: { athleteProfileId: tenant.athleteProfileId },
      }),
      tenant.userRole === 'owner'
        ? prisma.appUser.findMany({
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              email: true,
              name: true,
              role: true,
              isActive: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
    ]);

    athleteProfile = athlete;
    runningProfile = running;
    stravaIntegration = strava;
    managedUsers = users.map((u) => ({
      ...u,
      createdAt: u.createdAt.toISOString(),
    }));
  } catch (error) {
    console.error('Erro ao buscar dados na página de configurações:', error);
  }

  const stravaConnected = !!stravaIntegration?.accessToken;
  const stravaLastSync = stravaIntegration?.lastSyncAt
    ? stravaIntegration.lastSyncAt.toISOString()
    : null;
  const athleteStravaId = stravaIntegration?.athleteStravaId ?? null;
  const stravaScope = stravaIntegration?.scope ?? null;
  const stravaClientConfigured = Boolean(STRAVA_CONFIG.clientId);

  return (
    <SettingsClient
      athleteProfile={athleteProfile}
      runningProfile={runningProfile}
      stravaConnected={stravaConnected}
      stravaLastSync={stravaLastSync}
      athleteStravaId={athleteStravaId}
      stravaScope={stravaScope}
      stravaClientConfigured={stravaClientConfigured}
      currentUser={{
        id: tenant.userId,
        email: tenant.userEmail || '',
        name: tenant.userName ?? null,
        role: tenant.userRole,
      }}
      initialUsers={managedUsers}
    />
  );
}
