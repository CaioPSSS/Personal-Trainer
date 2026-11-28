import { prisma } from '@/lib/prisma';
import StrengthHubClient from '@/app/components/StrengthHubClient';
import { AthleteProfile, MesocyclePlan } from '@prisma/client';
import { redirect } from 'next/navigation';
import { resolveServerComponentTenant } from '@/lib/user-context';

export const dynamic = 'force-dynamic';

type ProfileWithMesocycles = AthleteProfile & {
  mesocycles: MesocyclePlan[];
};

export default async function StrengthPage() {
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
    console.error('Erro ao buscar perfil do atleta na página de musculação:', error);
  }

  return <StrengthHubClient initialAthleteProfile={athleteProfile} />;
}
