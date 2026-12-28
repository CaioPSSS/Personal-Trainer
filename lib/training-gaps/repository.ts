import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { isISODate, shiftISODate, signedDiffISODays, todayISO } from '@/lib/dates';
import {
  ActiveReturnRampState,
  DetectedUnexplainedGap,
  GapReason,
  GapReadinessContext,
  TrainingGapRecordLike,
  TrainingGapSeverity,
  TrainingGapSummaryItem,
  computeGapDurationDays,
  computeReturnRampProfile,
  createInactiveReturnRampState,
  expandISODateRange,
  formatGapReasonsPTBR,
  parseGapReasons,
  resolveActiveReturnRampState,
} from './return-ramp';

export interface AthleteGapOverview {
  today: string;
  activePause: TrainingGapSummaryItem | null;
  activeReturnRamp: ActiveReturnRampState;
  detectedUnexplainedGap: DetectedUnexplainedGap | null;
  lastActivityDate: string | null;
  daysSinceLastActivity: number | null;
  recentGaps: TrainingGapSummaryItem[];
  excusedDateSet: Set<string>;
  readinessGapContext: GapReadinessContext;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string }).code;
  const message = (err as { message?: string }).message ?? '';
  return code === 'P2021' || code === 'P2022' || /TrainingGap.*does not exist/i.test(message);
}

function toSummaryItem(gap: TrainingGapRecordLike): TrainingGapSummaryItem {
  const reasons = parseGapReasons(gap.reasons);
  return {
    id: gap.id,
    startDate: gap.startDate,
    endDate: gap.endDate,
    durationDays: computeGapDurationDays(gap.startDate, gap.endDate),
    reasons,
    reasonsLabelPTBR: formatGapReasonsPTBR(reasons),
    severity: gap.severity ?? null,
    symptomFreeConfirmed: gap.symptomFreeConfirmed,
    returnWeightKg: gap.returnWeightKg ?? null,
    notes: gap.notes ?? null,
    status: gap.status,
    returnStartedAt: gap.returnStartedAt ?? null,
    rampRequiredSessions: gap.rampRequiredSessions,
    excusedEventsCount: gap.excusedEventsCount,
  };
}

function buildEmptyOverview(today: string): AthleteGapOverview {
  return {
    today,
    activePause: null,
    activeReturnRamp: createInactiveReturnRampState(),
    detectedUnexplainedGap: null,
    lastActivityDate: null,
    daysSinceLastActivity: null,
    recentGaps: [],
    excusedDateSet: new Set<string>(),
    readinessGapContext: {
      isActivePauseToday: false,
      isReturnRampActive: false,
      rampPhase: 0,
      daysSinceLastActivity: null,
      hasIllness: false,
      symptomFreeConfirmed: true,
      reasonsLabelPTBR: null,
      loadReductionPct: 0,
      setsReductionPct: 0,
      rpeCap: null,
    },
  };
}

function dateIsCoveredByGaps(dateStr: string, gaps: TrainingGapRecordLike[]): boolean {
  return gaps.some(
    (g) => g.status !== 'cancelled' && dateStr >= g.startDate && dateStr <= g.endDate
  );
}

/**
 * Fetches the tenant-isolated TrainingGap overview, performs lightweight automatic lifecycle
 * transitions against real server todayISO() (NEVER against a previewed future date picker),
 * detects unexplained gaps >= 7 days, and computes the deterministic ReturnRampState.
 */
export async function fetchAthleteGapOverview(params: {
  athleteProfileId: string;
  runningProfileId?: string | null;
  today?: string;
}): Promise<AthleteGapOverview> {
  const { athleteProfileId } = params;
  const realToday = todayISO();
  const referenceDate =
    params.today && isISODate(params.today) ? params.today : realToday;
  const isPreviewMode = referenceDate !== realToday;
  const today = referenceDate;
  const oneYearAgo = shiftISODate(realToday, -365);

  try {
    const runningProfileId =
      params.runningProfileId !== undefined
        ? params.runningProfileId
        : (
            await prisma.runningProfile.findUnique({
              where: { athleteProfileId },
              select: { id: true },
            })
          )?.id ?? null;

    const [
      athleteProfile,
      rawGaps,
      lastStrength,
      lastRun,
      lastCross,
      activeMesocycle,
      activeRunningPlan,
    ] = await Promise.all([
      prisma.athleteProfile.findUnique({
        where: { id: athleteProfileId },
        select: { weeklyWorkoutsTarget: true },
      }),
      prisma.trainingGap.findMany({
        where: {
          athleteProfileId,
          status: { not: 'cancelled' },
        },
        orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
        take: 25,
      }),
      prisma.workoutExecution.findFirst({
        where: { athleteProfileId, status: 'completed', date: { lte: today } },
        orderBy: { date: 'desc' },
        select: { date: true },
      }),
      runningProfileId
        ? prisma.runningExecution.findFirst({
            where: { runningProfileId, date: { lte: today } },
            orderBy: { date: 'desc' },
            select: { date: true },
          })
        : Promise.resolve(null),
      prisma.crossTrainingActivity.findFirst({
        where: { athleteProfileId, status: 'completed', date: { lte: today } },
        orderBy: { date: 'desc' },
        select: { date: true },
      }),
      prisma.mesocyclePlan.findFirst({
        where: { athleteProfileId, status: 'active' },
        orderBy: { createdAt: 'desc' },
        select: { startDate: true, workoutDays: { select: { id: true } } },
      }),
      runningProfileId
        ? prisma.runningPlan.findFirst({
            where: { runningProfileId, status: 'active' },
            orderBy: { createdAt: 'desc' },
            select: {
              sessions: {
                orderBy: { scheduledDate: 'asc' },
                take: 1,
                select: { scheduledDate: true },
              },
            },
          })
        : Promise.resolve(null),
    ]);

    const weeklyTarget =
      athleteProfile?.weeklyWorkoutsTarget ??
      (activeMesocycle?.workoutDays.length || 3);

    // 1. Automatic transition: active_pause whose endDate < today -> returning (or completed if no ramp needed)
    const mutableGaps: TrainingGapRecordLike[] = rawGaps.map((g) => ({
      id: g.id,
      startDate: g.startDate,
      endDate: g.endDate,
      reasons: g.reasons,
      severity: g.severity,
      symptomFreeConfirmed: g.symptomFreeConfirmed,
      returnWeightKg: g.returnWeightKg,
      notes: g.notes,
      status: g.status,
      returnStartedAt: g.returnStartedAt,
      rampRequiredSessions: g.rampRequiredSessions,
      excusedEventsCount: g.excusedEventsCount,
    }));

    for (const g of mutableGaps) {
      if (g.status === 'active_pause' && g.endDate < realToday) {
        const rampProfile = computeReturnRampProfile({
          startDate: g.startDate,
          endDate: g.endDate,
          reasons: g.reasons,
          severity: g.severity,
          weeklyWorkoutsTarget: weeklyTarget,
        });
        const nextStatus = rampProfile.requiresRamp ? 'returning' : 'completed';
        const nextReturnStartedAt = shiftISODate(g.endDate, 1);

        if (!isPreviewMode) {
          await prisma.trainingGap.update({
            where: { id: g.id },
            data: {
              status: nextStatus,
              returnStartedAt: nextReturnStartedAt,
              rampRequiredSessions: rampProfile.totalRequiredSessions,
            },
          });
        }
        g.status = nextStatus;
        g.returnStartedAt = nextReturnStartedAt;
        g.rampRequiredSessions = rampProfile.totalRequiredSessions;
      }
    }

    // 2. Last completed activity across all sports
    const candidateDates = [lastStrength?.date, lastRun?.date, lastCross?.date].filter(
      (d): d is string => Boolean(d && isISODate(d))
    );
    candidateDates.sort();
    const lastActivityDate =
      candidateDates.length > 0 ? candidateDates[candidateDates.length - 1] : null;
    const daysSinceLastActivity = lastActivityDate
      ? Math.max(0, signedDiffISODays(lastActivityDate, today))
      : null;

    // 3. Determine active pause covering today or upcoming
    const activePauseRecord =
      mutableGaps.find(
        (g) => g.status === 'active_pause' && g.startDate <= today && g.endDate >= today
      ) ??
      mutableGaps.find((g) => g.status === 'active_pause' && g.endDate >= today) ??
      null;

    const isActivePauseToday = Boolean(
      activePauseRecord &&
        activePauseRecord.startDate <= today &&
        activePauseRecord.endDate >= today
    );

    // 4. Resolve active ReturnRamp from the latest 'returning' gap
    const latestReturningGap = mutableGaps.find((g) => g.status === 'returning') ?? null;
    let activeReturnRamp = createInactiveReturnRampState();

    if (latestReturningGap && !isActivePauseToday) {
      const returnStartedAt =
        latestReturningGap.returnStartedAt && isISODate(latestReturningGap.returnStartedAt)
          ? latestReturningGap.returnStartedAt
          : shiftISODate(latestReturningGap.endDate, 1);

      const completedSinceReturn = await prisma.workoutExecution.count({
        where: {
          athleteProfileId,
          status: 'completed',
          date: { gte: returnStartedAt, lte: today },
        },
      });

      activeReturnRamp = resolveActiveReturnRampState({
        today,
        gap: latestReturningGap,
        completedStrengthSinceReturn: completedSinceReturn,
        weeklyWorkoutsTarget: weeklyTarget,
      });

      if (!isPreviewMode && !activeReturnRamp.isActive) {
        await prisma.trainingGap.update({
          where: { id: latestReturningGap.id },
          data: { status: 'completed' },
        });
        latestReturningGap.status = 'completed';
      }
    }

    // 5. Detect unexplained gap (>= 7 days without completed activity, not covered by any TrainingGap)
    let detectedUnexplainedGap: DetectedUnexplainedGap | null = null;
    const fallbackPlanStartDate =
      activeMesocycle?.startDate && isISODate(activeMesocycle.startDate)
        ? activeMesocycle.startDate
        : activeRunningPlan?.sessions[0]?.scheduledDate &&
            isISODate(activeRunningPlan.sessions[0].scheduledDate)
          ? activeRunningPlan.sessions[0].scheduledDate
          : null;

    const gapAnchorDate = lastActivityDate ?? fallbackPlanStartDate;

    if (!isActivePauseToday && !activeReturnRamp.isActive && gapAnchorDate) {
      const rawDaysOff = lastActivityDate
        ? signedDiffISODays(gapAnchorDate, today) - 1
        : signedDiffISODays(gapAnchorDate, today);

      const effectiveStart = lastActivityDate
        ? shiftISODate(lastActivityDate, 1)
        : gapAnchorDate;
      const effectiveEnd = shiftISODate(today, -1);

      const durationDays =
        effectiveEnd >= effectiveStart
          ? computeGapDurationDays(effectiveStart, effectiveEnd)
          : 0;

      // Only trigger detection if athlete has >= 7 full missed days (or >= 7 days since last activity)
      if (
        (rawDaysOff >= 7 || durationDays >= 7) &&
        effectiveEnd >= effectiveStart &&
        !dateIsCoveredByGaps(effectiveEnd, mutableGaps) &&
        !dateIsCoveredByGaps(shiftISODate(effectiveEnd, -2), mutableGaps)
      ) {
        const orphanPlannedCount = await prisma.calendarEvent.count({
          where: {
            athleteProfileId,
            status: 'planned',
            date: { gte: effectiveStart, lte: effectiveEnd },
          },
        });

        detectedUnexplainedGap = {
          startDate: effectiveStart,
          endDate: effectiveEnd,
          lastActivityDate: gapAnchorDate,
          durationDays,
          orphanPlannedCount,
        };
      }
    }

    // 6. Passive ReturnRamp safety net ONLY when there is a genuinely unexplained gap
    // (never re-trigger immediately after the user explicitly dismissed/completed a gap covering the break).
    if (
      !isActivePauseToday &&
      !activeReturnRamp.isActive &&
      lastActivityDate &&
      detectedUnexplainedGap !== null
    ) {
      const passiveRamp = resolveActiveReturnRampState({
        today,
        gap: null,
        weeklyWorkoutsTarget: weeklyTarget,
        passiveLastActivityDate: lastActivityDate,
      });
      if (passiveRamp.isActive) {
        activeReturnRamp = passiveRamp;
      }
    }

    // 7. Build excusedDateSet for Streak Freeze (gaps within last 365 days + excused CalendarEvents)
    const excusedDateSet = new Set<string>();
    for (const g of mutableGaps) {
      if (g.status === 'cancelled') continue;
      if (g.endDate < oneYearAgo) continue;
      const clampedStart = g.startDate < oneYearAgo ? oneYearAgo : g.startDate;
      const clampedEnd = g.endDate > today ? today : g.endDate;
      for (const d of expandISODateRange(clampedStart, clampedEnd)) {
        excusedDateSet.add(d);
      }
    }

    const excusedEvents = await prisma.calendarEvent.findMany({
      where: {
        athleteProfileId,
        status: 'excused',
        date: { gte: oneYearAgo, lte: today },
      },
      select: { date: true },
    });
    for (const ev of excusedEvents) {
      excusedDateSet.add(ev.date);
    }

    const readinessGapContext: GapReadinessContext = {
      isActivePauseToday,
      isReturnRampActive: activeReturnRamp.isActive,
      rampPhase: activeReturnRamp.phase,
      daysSinceLastActivity,
      hasIllness: activeReturnRamp.hasIllness,
      symptomFreeConfirmed: activeReturnRamp.symptomFreeConfirmed,
      reasonsLabelPTBR: activePauseRecord
        ? formatGapReasonsPTBR(parseGapReasons(activePauseRecord.reasons))
        : activeReturnRamp.isActive
          ? activeReturnRamp.reasonsLabelPTBR
          : null,
      loadReductionPct: activeReturnRamp.isActive
        ? Math.round((1 - activeReturnRamp.loadMultiplier) * 100)
        : 0,
      setsReductionPct: activeReturnRamp.isActive
        ? Math.round((1 - activeReturnRamp.setsMultiplier) * 100)
        : 0,
      rpeCap: activeReturnRamp.rpeCap,
    };

    return {
      today,
      activePause: activePauseRecord ? toSummaryItem(activePauseRecord) : null,
      activeReturnRamp,
      detectedUnexplainedGap,
      lastActivityDate,
      daysSinceLastActivity,
      recentGaps: mutableGaps.slice(0, 10).map(toSummaryItem),
      excusedDateSet,
      readinessGapContext,
    };
  } catch (err) {
    if (isMissingTableError(err)) {
      console.warn('[TrainingGap] Tabela TrainingGap ausente no banco; execute prisma migrate deploy.');
      return buildEmptyOverview(today);
    }
    throw err;
  }
}

/**
 * Returns a Set of ISO dates ("YYYY-MM-DD") blocked by active pauses within a horizon.
 * Used by strength & cross-training schedulers to prevent recreating planned workouts during pauses.
 * Completed/dismissed gaps never block future scheduling.
 */
export async function fetchPausedDateSet(
  athleteProfileId: string,
  startDate: string,
  endDate: string
): Promise<Set<string>> {
  const paused = new Set<string>();
  if (!isISODate(startDate) || !isISODate(endDate) || endDate < startDate) {
    return paused;
  }

  try {
    const gaps = await prisma.trainingGap.findMany({
      where: {
        athleteProfileId,
        status: 'active_pause',
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
      select: { startDate: true, endDate: true },
    });

    for (const gap of gaps) {
      const clampedStart = gap.startDate < startDate ? startDate : gap.startDate;
      const clampedEnd = gap.endDate > endDate ? endDate : gap.endDate;
      for (const d of expandISODateRange(clampedStart, clampedEnd)) {
        paused.add(d);
      }
    }
  } catch (err) {
    if (isMissingTableError(err)) {
      return paused;
    }
    throw err;
  }

  return paused;
}

/**
 * Excuses all planned CalendarEvents, RunningSessions, and CrossTrainingActivities inside [startDate, endDate]
 * atomically inside a Prisma transaction.
 * Merges overlapping active_pause / returning gaps cleanly instead of orphaning outer excused days.
 */
export async function createOrUpdateTrainingGapTx(params: {
  athleteProfileId: string;
  runningProfileId: string | null;
  today: string;
  startDate: string;
  endDate: string;
  reasons: GapReason[];
  severity?: TrainingGapSeverity | null;
  symptomFreeConfirmed: boolean;
  returnWeightKg?: number | null;
  notes?: string | null;
  mode?: 'auto' | 'active_pause' | 'returning';
}): Promise<{ gap: TrainingGapSummaryItem; excusedCount: number }> {
  const {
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
    mode = 'auto',
  } = params;

  const athlete = await prisma.athleteProfile.findUnique({
    where: { id: athleteProfileId },
    select: { weeklyWorkoutsTarget: true },
  });

  const result = await prisma.$transaction(async (tx) => {
    const overlapping = await tx.trainingGap.findMany({
      where: {
        athleteProfileId,
        status: { in: ['active_pause', 'returning'] },
        startDate: { lte: endDate },
        endDate: { gte: startDate },
      },
    });

    let mergedStart = startDate;
    let mergedEnd = endDate;
    const reasonSet = new Set<GapReason>(parseGapReasons(reasons));
    let mergedSeverity: TrainingGapSeverity | null = severity ?? null;
    let mergedSymptomFree = symptomFreeConfirmed;
    let mergedWeight = returnWeightKg ?? null;
    const noteParts: string[] = [];

    for (const prev of overlapping) {
      if (prev.startDate < mergedStart) mergedStart = prev.startDate;
      if (prev.endDate > mergedEnd) mergedEnd = prev.endDate;
      for (const r of parseGapReasons(prev.reasons)) {
        if (r !== 'unspecified') reasonSet.add(r);
      }
      if (prev.severity === 'moderate_severe' || mergedSeverity === 'moderate_severe') {
        mergedSeverity = 'moderate_severe';
      } else if (prev.severity === 'mild' && !mergedSeverity) {
        mergedSeverity = 'mild';
      }
      if (prev.symptomFreeConfirmed === false) {
        mergedSymptomFree = false;
      }
      if (mergedWeight == null && prev.returnWeightKg != null) {
        mergedWeight = prev.returnWeightKg;
      }
      if (prev.notes?.trim() && !noteParts.includes(prev.notes.trim())) {
        noteParts.push(prev.notes.trim());
      }
    }

    if (notes?.trim() && !noteParts.includes(notes.trim())) {
      noteParts.push(notes.trim());
    }

    const mergedReasons = parseGapReasons(Array.from(reasonSet));
    const mergedNotes = noteParts.length > 0 ? noteParts.join(' | ').slice(0, 1000) : null;

    const rampProfile = computeReturnRampProfile({
      startDate: mergedStart,
      endDate: mergedEnd,
      reasons: mergedReasons,
      severity: mergedSeverity,
      weeklyWorkoutsTarget: athlete?.weeklyWorkoutsTarget ?? 3,
    });

    const isFutureOrOngoingPause =
      mode === 'active_pause' || (mode === 'auto' && mergedEnd >= today);
    const status = isFutureOrOngoingPause
      ? 'active_pause'
      : rampProfile.requiresRamp
        ? 'returning'
        : 'completed';
    const returnStartedAt = isFutureOrOngoingPause
      ? null
      : shiftISODate(mergedEnd, 1) > today
        ? today
        : shiftISODate(mergedEnd, 1);

    const [calResult, runResult, crossResult] = await Promise.all([
      tx.calendarEvent.updateMany({
        where: {
          athleteProfileId,
          status: 'planned',
          date: { gte: mergedStart, lte: mergedEnd },
        },
        data: { status: 'excused' },
      }),
      runningProfileId
        ? tx.runningSession.updateMany({
            where: {
              runningPlan: { runningProfileId },
              status: 'planned',
              scheduledDate: { gte: mergedStart, lte: mergedEnd },
            },
            data: { status: 'excused' },
          })
        : Promise.resolve({ count: 0 }),
      tx.crossTrainingActivity.updateMany({
        where: {
          athleteProfileId,
          status: 'planned',
          date: { gte: mergedStart, lte: mergedEnd },
        },
        data: { status: 'excused' },
      }),
    ]);

    const excusedEventsCount = calResult.count;
    const totalExcused = calResult.count + runResult.count + crossResult.count;

    if (overlapping.length > 0) {
      await tx.trainingGap.updateMany({
        where: { id: { in: overlapping.map((o) => o.id) } },
        data: { status: 'cancelled' },
      });
    }

    const created = await tx.trainingGap.create({
      data: {
        athleteProfileId,
        startDate: mergedStart,
        endDate: mergedEnd,
        reasons: mergedReasons as unknown as Prisma.InputJsonValue,
        severity: mergedSeverity,
        symptomFreeConfirmed: mergedSymptomFree,
        returnWeightKg: mergedWeight,
        notes: mergedNotes,
        status,
        returnStartedAt,
        rampRequiredSessions: rampProfile.totalRequiredSessions,
        excusedEventsCount,
      },
    });

    // Update current bodyWeightKg cleanly (NO nutritional alerts / NO metabolic dietGoal warning per user Decision 4)
    if (typeof returnWeightKg === 'number' && returnWeightKg >= 25 && returnWeightKg <= 300) {
      await tx.athleteProfile.update({
        where: { id: athleteProfileId },
        data: { bodyWeightKg: returnWeightKg },
      });
      await tx.wellnessDaily.upsert({
        where: { athleteProfileId_date: { athleteProfileId, date: today } },
        update: { bodyWeightKg: returnWeightKg },
        create: {
          athleteProfileId,
          date: today,
          bodyWeightKg: returnWeightKg,
        },
      });
    }

    return { created, totalExcused };
  });

  return {
    gap: toSummaryItem({
      ...result.created,
      reasons: result.created.reasons,
      severity: result.created.severity,
      status: result.created.status,
    }),
    excusedCount: result.totalExcused,
  };
}

/**
 * Restores excused planned events back to 'planned' inside [startDate, endDate] for dates >= minDate,
 * skipping any dates still covered by another non-cancelled TrainingGap.
 */
export async function restoreExcusedEventsInRange(params: {
  athleteProfileId: string;
  runningProfileId: string | null;
  startDate: string;
  endDate: string;
  minDate: string;
  excludeGapId?: string;
}): Promise<number> {
  const { athleteProfileId, runningProfileId, startDate, endDate, minDate, excludeGapId } = params;
  const effectiveStart = startDate > minDate ? startDate : minDate;
  if (effectiveStart > endDate) return 0;

  const otherGaps = await prisma.trainingGap.findMany({
    where: {
      athleteProfileId,
      status: { not: 'cancelled' },
      ...(excludeGapId ? { id: { not: excludeGapId } } : {}),
      startDate: { lte: endDate },
      endDate: { gte: effectiveStart },
    },
    select: { startDate: true, endDate: true },
  });

  const protectedDates = new Set<string>();
  for (const g of otherGaps) {
    const cs = g.startDate < effectiveStart ? effectiveStart : g.startDate;
    const ce = g.endDate > endDate ? endDate : g.endDate;
    for (const d of expandISODateRange(cs, ce)) {
      protectedDates.add(d);
    }
  }

  const datesToRestore = expandISODateRange(effectiveStart, endDate).filter(
    (d) => !protectedDates.has(d)
  );
  if (datesToRestore.length === 0) return 0;

  const [calRes, runRes, crossRes] = await prisma.$transaction([
    prisma.calendarEvent.updateMany({
      where: {
        athleteProfileId,
        status: 'excused',
        date: { in: datesToRestore },
      },
      data: { status: 'planned' },
    }),
    runningProfileId
      ? prisma.runningSession.updateMany({
          where: {
            runningPlan: { runningProfileId },
            status: 'excused',
            scheduledDate: { in: datesToRestore },
          },
          data: { status: 'planned' },
        })
      : prisma.runningSession.updateMany({
          where: { id: '__never__' },
          data: { status: 'planned' },
        }),
    prisma.crossTrainingActivity.updateMany({
      where: {
        athleteProfileId,
        status: 'excused',
        date: { in: datesToRestore },
      },
      data: { status: 'planned' },
    }),
  ]);

  return calRes.count + runRes.count + crossRes.count;
}
