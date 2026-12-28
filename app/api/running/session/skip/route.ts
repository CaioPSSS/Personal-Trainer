import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { invalidateCalendarSyncCache } from '@/lib/scheduling/calendar-cache';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }

  try {
    const body = await req.json();
    const { sessionId } = body;

    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId é obrigatório.' }, { status: 400 });
    }

    const session = await prisma.runningSession.findFirst({
      where: {
        id: sessionId,
        runningPlan: { runningProfileId: tenant.runningProfileId },
      },
    });

    if (!session) {
      return NextResponse.json({ error: 'Sessão de corrida não encontrada.' }, { status: 404 });
    }

    const updatedSession = await prisma.runningSession.update({
      where: { id: sessionId },
      data: { status: 'skipped' },
    });

    // Also update associated calendar event if exists
    await prisma.calendarEvent.updateMany({
      where: {
        athleteProfileId: tenant.athleteProfileId,
        referenceId: sessionId,
        referenceModel: 'RunningSession',
      },
      data: { status: 'skipped' },
    });

    invalidateCalendarSyncCache(tenant.athleteProfileId);
    return NextResponse.json({ success: true, session: updatedSession });
  } catch (error) {
    console.error('[Running Session Skip] Erro ao pular sessão:', error);
    return NextResponse.json({ error: 'Falha ao marcar treino como pulado.' }, { status: 500 });
  }
}
