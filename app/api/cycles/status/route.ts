import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { todayISO } from '@/lib/dates';
import { parseAvailableDayIndices } from '@/lib/scheduling/strength-scheduler';
import {
  evaluateRunningCycleStatus,
  evaluateStrengthCycleStatus,
} from '@/lib/scheduling/cycle-status';
import { fetchAthleteGapOverview } from '@/lib/training-gaps/repository';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const today = todayISO();

    const [
      athleteProfile,
      activeMesocycle,
      runningProfile,
      activeRunningPlan,
      gapOverview,
    ] = await Promise.all([
      prisma.athleteProfile.findUnique({
        where: { id: athleteProfileId },
        select: {
          availableDays: true,
          weeklyWorkoutsTarget: true,
        },
      }),
      prisma.mesocyclePlan.findFirst({
        where: {
          athleteProfileId,
          status: 'active',
        },
        orderBy: { createdAt: 'desc' },
        include: {
          workoutDays: {
            select: { id: true },
          },
        },
      }),
      prisma.runningProfile.findUnique({
        where: { id: runningProfileId },
        select: {
          availableDays: true,
          weeklyRunsTarget: true,
        },
      }),
      prisma.runningPlan.findFirst({
        where: {
          runningProfileId,
          status: 'active',
        },
        orderBy: { createdAt: 'desc' },
        include: {
          sessions: {
            select: {
              scheduledDate: true,
              status: true,
            },
            orderBy: { scheduledDate: 'asc' },
          },
        },
      }),
      fetchAthleteGapOverview({
        athleteProfileId,
        runningProfileId,
        today,
      }),
    ]);

    const strengthAvailableDays = parseAvailableDayIndices(athleteProfile?.availableDays);
    const strengthWeeklyTarget =
      athleteProfile?.weeklyWorkoutsTarget ??
      (activeMesocycle?.workoutDays.length || 3);

    const runningAvailableDays = parseAvailableDayIndices(
      runningProfile?.availableDays ?? ['tuesday', 'thursday', 'saturday']
    );
    const runningWeeklyTarget = runningProfile?.weeklyRunsTarget ?? 3;

    let completedWorkoutsCount = 0;
    let remainingStrengthPlannedCount = 0;
    let lastStrengthScheduledDate: string | null = null;

    if (activeMesocycle) {
      const [completedCount, remainingPlanned, latestStrengthEvent] = await Promise.all([
        prisma.workoutExecution.count({
          where: {
            athleteProfileId,
            mesocyclePlanId: activeMesocycle.id,
            status: 'completed',
          },
        }),
        prisma.calendarEvent.count({
          where: {
            athleteProfileId,
            eventType: 'strength',
            status: 'planned',
            date: { gte: today },
          },
        }),
        prisma.calendarEvent.findFirst({
          where: {
            athleteProfileId,
            eventType: 'strength',
            date: activeMesocycle.startDate ? { gte: activeMesocycle.startDate } : undefined,
          },
          orderBy: { date: 'desc' },
          select: { date: true },
        }),
      ]);

      completedWorkoutsCount = completedCount;
      remainingStrengthPlannedCount = remainingPlanned;
      lastStrengthScheduledDate = latestStrengthEvent?.date ?? null;
    }

    const strength = evaluateStrengthCycleStatus({
      today,
      activePlan: activeMesocycle,
      availableDayIndices: strengthAvailableDays,
      weeklyWorkoutsTarget: strengthWeeklyTarget,
      completedWorkoutsCount,
      remainingPlannedCount: remainingStrengthPlannedCount,
      lastScheduledEventDate: lastStrengthScheduledDate,
    });

    const running = evaluateRunningCycleStatus({
      today,
      activePlan: activeRunningPlan,
      availableDayIndices: runningAvailableDays,
      weeklyRunsTarget: runningWeeklyTarget,
    });

    return NextResponse.json({
      today,
      strength,
      running,
      anyNeedsRenewal: strength.needsRenewal || running.needsRenewal,
      gapContext: {
        hasActivePause: Boolean(gapOverview.activePause),
        hasActiveReturnRamp: gapOverview.activeReturnRamp.isActive,
        hasUnexplainedGap: Boolean(gapOverview.detectedUnexplainedGap),
        reasonsLabelPTBR: gapOverview.activeReturnRamp.isActive
          ? gapOverview.activeReturnRamp.reasonsLabelPTBR
          : gapOverview.activePause?.reasonsLabelPTBR ?? null,
        durationDays: gapOverview.activeReturnRamp.isActive
          ? gapOverview.activeReturnRamp.durationDays
          : gapOverview.detectedUnexplainedGap?.durationDays ??
            gapOverview.activePause?.durationDays ??
            0,
      },
    });
  } catch (error) {
    console.error('[GET /api/cycles/status] Erro ao avaliar status dos ciclos:', error);
    return NextResponse.json(
      { error: 'Falha ao verificar status dos ciclos de treino.' },
      { status: 500 }
    );
  }
}
