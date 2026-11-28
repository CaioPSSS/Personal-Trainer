import { prisma } from '@/lib/prisma';
import ExecutiveDashboard from '@/app/components/ExecutiveDashboard';
import { AthleteProfile, MesocyclePlan } from '@prisma/client';
import { redirect } from 'next/navigation';

import { createCalendarFeedToken } from '@/lib/auth';
import { calculateCurrentWeek, formatDateLongPTBR } from '@/lib/dateUtils';
import { resolveServerComponentTenant } from '@/lib/user-context';

export const dynamic = 'force-dynamic';

type ProfileWithMesocycles = AthleteProfile & {
  mesocycles: MesocyclePlan[];
};

export default async function HomePage() {
  const tenant = await resolveServerComponentTenant();
  if (!tenant) {
    redirect('/login');
  }

  let athleteProfile: ProfileWithMesocycles | null = null;

  try {
    athleteProfile = await prisma.athleteProfile.findUnique({
      where: { id: tenant.athleteProfileId },
      include: {
        mesocycles: {
          where: { status: 'active' },
        },
      },
    });
  } catch (error) {
    console.error('Erro ao buscar perfil do atleta na página principal:', error);
  }

  const activeMesocycle = athleteProfile?.mesocycles?.[0] || null;
  const currentWeekNumber = calculateCurrentWeek(
    activeMesocycle?.startDate ?? activeMesocycle?.createdAt,
    activeMesocycle?.durationWeeks || 4
  );
  const currentDateFormatted = formatDateLongPTBR();
  const calendarFeedToken = createCalendarFeedToken(tenant.athleteProfileId);

  return (
    <ExecutiveDashboard
      athleteProfile={athleteProfile}
      initialCurrentWeek={currentWeekNumber}
      currentDateFormatted={currentDateFormatted}
      calendarFeedToken={calendarFeedToken}
    />
  );
}
