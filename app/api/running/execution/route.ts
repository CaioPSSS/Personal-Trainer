import { NextRequest, NextResponse, after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { calculateRunningCalories, resolveAthleteWeightKg } from '@/lib/calories';
import { syncDayToMetabolicTracker } from '@/lib/integrations/metabolic-tracker';
import { todayISO } from '@/lib/dates';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }

  try {
    const { searchParams } = new URL(req.url);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') ?? '30', 10)));

    const executions = await prisma.runningExecution.findMany({
      where: { runningProfileId: tenant.runningProfileId },
      orderBy: { date: 'desc' },
      take: limit,
      include: {
        runningSession: {
          select: {
            id: true,
            title: true,
            sessionType: true,
            totalDistanceKm: true,
            targetPaceSec: true,
          },
        },
      },
    });

    return NextResponse.json({ executions });
  } catch (error) {
    console.error('[Running Execution] Erro ao buscar execuções:', error);
    return NextResponse.json(
      { error: 'Falha ao buscar execuções de corrida.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const body = await req.json();

    const distanceKm = Number(body.distanceKm);
    let durationSeconds = Number(body.durationSeconds);
    if (!durationSeconds && body.durationMinutes) {
      durationSeconds = Math.round(Number(body.durationMinutes) * 60);
    }

    if (isNaN(distanceKm) || distanceKm <= 0 || isNaN(durationSeconds) || durationSeconds <= 0) {
      return NextResponse.json(
        { error: 'Distância (km) e duração (segundos/minutos) válidas são obrigatórias.' },
        { status: 400 }
      );
    }

    const todayStr = todayISO();
    const date = body.date ? String(body.date).trim() : todayStr;
    const sessionRpe = body.sessionRpe != null ? Number(body.sessionRpe) : null;
    const avgHeartRate = body.avgHeartRate != null ? Number(body.avgHeartRate) : null;
    const maxHeartRate = body.maxHeartRate != null ? Number(body.maxHeartRate) : null;
    const notes = body.notes ? String(body.notes).trim() : null;
    const runningSessionId = body.runningSessionId ? String(body.runningSessionId).trim() : undefined;

    const avgPaceSec =
      body.avgPaceSec != null
        ? Number(body.avgPaceSec)
        : Math.round(durationSeconds / distanceKm);

    // Resolve athlete weight and compute running calories
    const athleteWeightKg = await resolveAthleteWeightKg(athleteProfileId, date);
    const runCal = calculateRunningCalories({
      athleteWeightKg,
      distanceKm,
      elevationGainM: body.elevationGainM != null ? Number(body.elevationGainM) : null,
      durationSeconds,
      avgHeartRate,
    });
    const caloriesBurned = runCal.totalCalories;

    const executionResult = await prisma.$transaction(async (tx) => {
      // 1. Identify matching planned session belonging to this athlete
      let matchedSession = null;
      if (runningSessionId) {
        matchedSession = await tx.runningSession.findFirst({
          where: {
            id: runningSessionId,
            runningPlan: { runningProfileId },
          },
        });
      } else {
        matchedSession = await tx.runningSession.findFirst({
          where: {
            scheduledDate: date,
            status: 'planned',
            runningPlan: { runningProfileId },
          },
          orderBy: { createdAt: 'desc' },
        });
      }

      // 2. Create RunningExecution record
      const execution = await tx.runningExecution.create({
        data: {
          runningProfileId,
          runningSessionId: matchedSession?.id ?? null,
          date,
          source: 'manual',
          distanceKm,
          durationSeconds,
          avgPaceSec,
          avgHeartRate,
          maxHeartRate,
          caloriesBurned,
          caloriesSource: 'estimated',
          sessionRpe,
          notes,
        },
      });

      // 3. If matched with planned session, mark session completed and update CalendarEvent
      if (matchedSession) {
        await tx.runningSession.update({
          where: { id: matchedSession.id },
          data: { status: 'completed' },
        });

        const existingEvent = await tx.calendarEvent.findFirst({
          where: {
            athleteProfileId,
            referenceId: matchedSession.id,
            referenceModel: 'RunningSession',
          },
        });

        if (existingEvent) {
          await tx.calendarEvent.update({
            where: { id: existingEvent.id },
            data: {
              status: 'completed',
              referenceId: execution.id,
              referenceModel: 'RunningExecution',
              title: `${matchedSession.title} (${distanceKm.toFixed(1)} km)`,
              caloriesBurned,
            },
          });
        } else {
          await tx.calendarEvent.create({
            data: {
              athleteProfileId,
              date,
              eventType: 'running',
              referenceId: execution.id,
              referenceModel: 'RunningExecution',
              title: `${matchedSession.title} (${distanceKm.toFixed(1)} km)`,
              status: 'completed',
              colorCode: '#10b981',
              caloriesBurned,
              sortOrder: 1,
            },
          });
        }
      } else {
        // Create new completed CalendarEvent for unplanned execution
        await tx.calendarEvent.create({
          data: {
            athleteProfileId,
            date,
            eventType: 'running',
            referenceId: execution.id,
            referenceModel: 'RunningExecution',
            title: `Corrida Manual (${distanceKm.toFixed(1)} km)`,
            status: 'completed',
            colorCode: '#10b981',
            caloriesBurned,
            sortOrder: 1,
          },
        });
      }

      return execution;
    });

    // Sincroniza o dia consolidado com o Meu Rastreador Metabólico via after()
    if (executionResult) {
      after(async () => {
        try {
          await syncDayToMetabolicTracker(date, {}, athleteProfileId);
        } catch (err) {
          console.warn('[MetabolicSync] Falha no sync consolidado de corrida:', err);
        }
      });
    }

    return NextResponse.json({
      success: true,
      execution: executionResult,
    });
  } catch (error) {
    console.error('[Running Execution] Erro ao registrar execução manual:', error);
    return NextResponse.json(
      { error: 'Falha ao registrar execução manual de corrida.' },
      { status: 500 }
    );
  }
}
