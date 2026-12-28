import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { isISODate, shiftISODate, todayISO } from '@/lib/dates';
import {
  TrainingGapSeverity,
  computeGapDurationDays,
  computeReturnRampProfile,
  parseGapReasons,
} from '@/lib/training-gaps/return-ramp';
import {
  createOrUpdateTrainingGapTx,
  fetchAthleteGapOverview,
  restoreExcusedEventsInRange,
} from '@/lib/training-gaps/repository';
import { invalidateCalendarSyncCache } from '@/lib/scheduling/calendar-cache';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const today = todayISO();
    const overview = await fetchAthleteGapOverview({
      athleteProfileId,
      runningProfileId,
      today,
    });

    return NextResponse.json({
      today: overview.today,
      activePause: overview.activePause,
      activeReturnRamp: overview.activeReturnRamp,
      detectedUnexplainedGap: overview.detectedUnexplainedGap,
      lastActivityDate: overview.lastActivityDate,
      daysSinceLastActivity: overview.daysSinceLastActivity,
      recentGaps: overview.recentGaps,
    });
  } catch (error) {
    console.error('[GET /api/training-gaps] Erro ao consultar pausas e retorno:', error);
    return NextResponse.json(
      { error: 'Falha ao consultar pausas e rampa de retorno.' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const body = (await request.json()) as {
      startDate?: string;
      endDate?: string;
      reasons?: unknown;
      severity?: string | null;
      symptomFreeConfirmed?: boolean;
      returnWeightKg?: number | string | null;
      notes?: string | null;
      mode?: 'auto' | 'active_pause' | 'returning';
    };

    const today = todayISO();
    const startDate = body.startDate;
    let endDate = body.endDate;

    if (!isISODate(startDate) || !isISODate(endDate)) {
      return NextResponse.json(
        { error: 'Datas startDate e endDate válidas (YYYY-MM-DD) são obrigatórias.' },
        { status: 400 }
      );
    }
    if (endDate < startDate) {
      return NextResponse.json(
        { error: 'A data final não pode ser anterior à data inicial.' },
        { status: 400 }
      );
    }

    const mode =
      body.mode === 'active_pause' || body.mode === 'returning' || body.mode === 'auto'
        ? body.mode
        : 'auto';

    if (mode === 'returning') {
      if (startDate > today) {
        return NextResponse.json(
          { error: 'Não é possível registrar um retorno para uma pausa que ainda não começou.' },
          { status: 400 }
        );
      }
      if (endDate >= today) {
        endDate = startDate < today ? shiftISODate(today, -1) : today;
      }
    }

    const durationDays = computeGapDurationDays(startDate, endDate);
    if (durationDays > 180) {
      return NextResponse.json(
        { error: 'O intervalo máximo permitido para uma única pausa é de 180 dias.' },
        { status: 400 }
      );
    }

    const reasons = parseGapReasons(body.reasons);
    const severity: TrainingGapSeverity | null =
      body.severity === 'mild' || body.severity === 'moderate_severe'
        ? body.severity
        : null;

    const symptomFreeConfirmed =
      typeof body.symptomFreeConfirmed === 'boolean' ? body.symptomFreeConfirmed : true;

    let returnWeightKg: number | null = null;
    if (
      body.returnWeightKg !== undefined &&
      body.returnWeightKg !== null &&
      String(body.returnWeightKg).trim() !== ''
    ) {
      const parsedWeight = Number(body.returnWeightKg);
      if (!Number.isFinite(parsedWeight) || parsedWeight < 25 || parsedWeight > 300) {
        return NextResponse.json(
          { error: 'O peso corporal deve estar entre 25 kg e 300 kg.' },
          { status: 400 }
        );
      }
      returnWeightKg = Math.round(parsedWeight * 10) / 10;
    }

    const notes = typeof body.notes === 'string' ? body.notes.slice(0, 1000) : null;

    const { gap, excusedCount } = await createOrUpdateTrainingGapTx({
      athleteProfileId,
      runningProfileId,
      today,
      startDate,
      endDate,
      reasons,
      severity,
      symptomFreeConfirmed,
      returnWeightKg,
      notes,
      mode,
    });

    invalidateCalendarSyncCache(athleteProfileId);

    const overview = await fetchAthleteGapOverview({
      athleteProfileId,
      runningProfileId,
      today,
    });

    return NextResponse.json(
      {
        success: true,
        gap,
        excusedCount,
        activePause: overview.activePause,
        activeReturnRamp: overview.activeReturnRamp,
        detectedUnexplainedGap: overview.detectedUnexplainedGap,
        recentGaps: overview.recentGaps,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('[POST /api/training-gaps] Erro ao salvar pausa:', error);
    return NextResponse.json(
      { error: 'Falha ao registrar pausa de treino.' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const body = (await request.json()) as {
      id?: string;
      action?: 'end_pause_early' | 'dismiss_ramp' | 'cancel';
    };

    if (!body.id || !body.action) {
      return NextResponse.json(
        { error: 'Os campos id e action são obrigatórios.' },
        { status: 400 }
      );
    }

    const existing = await prisma.trainingGap.findFirst({
      where: {
        id: body.id,
        athleteProfileId,
      },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Pausa não encontrada.' }, { status: 404 });
    }

    const today = todayISO();
    let restoredCount = 0;

    if (body.action === 'cancel') {
      if (existing.status !== 'active_pause' && existing.status !== 'returning') {
        return NextResponse.json(
          { error: 'Apenas pausas ativas ou retornos em andamento podem ser cancelados.' },
          { status: 400 }
        );
      }
      await prisma.trainingGap.update({
        where: { id: existing.id },
        data: { status: 'cancelled' },
      });
      restoredCount = await restoreExcusedEventsInRange({
        athleteProfileId,
        runningProfileId,
        startDate: existing.startDate,
        endDate: existing.endDate,
        minDate: existing.startDate,
        excludeGapId: existing.id,
      });
    } else if (body.action === 'dismiss_ramp') {
      if (existing.status !== 'returning') {
        return NextResponse.json(
          { error: 'Apenas uma Rampa de Retorno em andamento pode ser concluída manualmente.' },
          { status: 400 }
        );
      }
      await prisma.trainingGap.update({
        where: { id: existing.id },
        data: { status: 'completed' },
      });
    } else if (body.action === 'end_pause_early') {
      if (existing.status !== 'active_pause') {
        return NextResponse.json(
          { error: 'Apenas uma pausa ativa ou agendada pode ser encerrada antecipadamente.' },
          { status: 400 }
        );
      }
      const yesterday = shiftISODate(today, -1);
      if (existing.startDate >= today) {
        // Pause hasn't started yet: cancel completely and restore future planned events
        await prisma.trainingGap.update({
          where: { id: existing.id },
          data: { status: 'cancelled' },
        });
        restoredCount = await restoreExcusedEventsInRange({
          athleteProfileId,
          runningProfileId,
          startDate: existing.startDate,
          endDate: existing.endDate,
          minDate: today,
          excludeGapId: existing.id,
        });
      } else {
        // Pause already in progress: close it as of yesterday and activate return ramp starting today
        const athlete = await prisma.athleteProfile.findUnique({
          where: { id: athleteProfileId },
          select: { weeklyWorkoutsTarget: true },
        });
        const profile = computeReturnRampProfile({
          startDate: existing.startDate,
          endDate: yesterday,
          reasons: existing.reasons,
          severity: existing.severity,
          weeklyWorkoutsTarget: athlete?.weeklyWorkoutsTarget ?? 3,
        });
        await prisma.trainingGap.update({
          where: { id: existing.id },
          data: {
            endDate: yesterday,
            status: profile.requiresRamp ? 'returning' : 'completed',
            returnStartedAt: today,
            rampRequiredSessions: profile.totalRequiredSessions,
          },
        });
        restoredCount = await restoreExcusedEventsInRange({
          athleteProfileId,
          runningProfileId,
          startDate: today,
          endDate: existing.endDate,
          minDate: today,
          excludeGapId: existing.id,
        });
      }
    } else {
      return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
    }

    invalidateCalendarSyncCache(athleteProfileId);

    const overview = await fetchAthleteGapOverview({
      athleteProfileId,
      runningProfileId,
      today,
    });

    return NextResponse.json({
      success: true,
      restoredCount,
      activePause: overview.activePause,
      activeReturnRamp: overview.activeReturnRamp,
      detectedUnexplainedGap: overview.detectedUnexplainedGap,
      recentGaps: overview.recentGaps,
    });
  } catch (error) {
    console.error('[PATCH /api/training-gaps] Erro ao atualizar pausa:', error);
    return NextResponse.json(
      { error: 'Falha ao atualizar status da pausa.' },
      { status: 500 }
    );
  }
}
