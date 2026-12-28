/**
 * Pure Deterministic Return Ramp Engine for Training Gaps, Travel & Post-Illness Recovery.
 *
 * Governs strength load/volume scaling, RPE caps, running pace decay, Week 1 aerobic protection,
 * and anti-double-discount prescription modifiers without any Prisma/DB dependency.
 */

import { isISODate, shiftISODate, signedDiffISODays } from '@/lib/dates';
import type { RunningPlanOutput } from '@/lib/ai/running-contracts';

export const GAP_REASONS = ['travel', 'illness', 'injury', 'routine', 'unspecified'] as const;
export type GapReason = (typeof GAP_REASONS)[number];

export type TrainingGapSeverity = 'mild' | 'moderate_severe';
export type TrainingGapStatus = 'active_pause' | 'returning' | 'completed' | 'cancelled';

export interface TrainingGapRecordLike {
  id: string;
  startDate: string;
  endDate: string;
  reasons: unknown;
  severity?: TrainingGapSeverity | null;
  symptomFreeConfirmed: boolean;
  returnWeightKg?: number | null;
  notes?: string | null;
  status: TrainingGapStatus;
  returnStartedAt?: string | null;
  rampRequiredSessions: number;
  excusedEventsCount: number;
}

export interface ReturnRampPhaseProfile {
  requiresRamp: boolean;
  durationDays: number;
  durationBucket: 'minimal' | 'short' | 'medium' | 'long';
  dominantProfile: 'healthy' | 'illness_mild_or_injury' | 'illness_severe' | 'long_layoff';
  phase1Sessions: number;
  phase2Sessions: number;
  totalRequiredSessions: number;
  phase1: {
    loadMultiplier: number;
    setsMultiplier: number;
    rpeCap: number;
  };
  phase2: {
    loadMultiplier: number;
    setsMultiplier: number;
    rpeCap: number;
  };
  runningPaceDecayPercent: number;
  runningWeek1VolumeScale: number;
  runningWeek2VolumeScale: number;
  prohibitHighIntensityRunningWeek1: boolean;
}

export interface ActiveReturnRampState {
  isActive: boolean;
  isPassiveFallback: boolean;
  gapId: string | null;
  gapStartDate: string | null;
  gapEndDate: string | null;
  returnStartedAt: string | null;
  durationDays: number;
  reasons: GapReason[];
  reasonsLabelPTBR: string;
  severity: TrainingGapSeverity | null;
  symptomFreeConfirmed: boolean;
  hasIllness: boolean;
  hasInjury: boolean;
  notes: string | null;
  phase: 0 | 1 | 2;
  phaseLabelPTBR: string;
  completedStrengthSinceReturn: number;
  phase1Sessions: number;
  phase2Sessions: number;
  totalRequiredSessions: number;
  sessionsRemainingInPhase: number;
  loadMultiplier: number;
  setsMultiplier: number;
  rpeCap: number | null;
  runningPaceDecayPercent: number;
  runningWeek1VolumeScale: number;
  runningWeek2VolumeScale: number;
  prohibitHighIntensityRunningWeek1: boolean;
  blockAdvancedTechniques: boolean;
}

export interface TrainingGapSummaryItem {
  id: string;
  startDate: string;
  endDate: string;
  durationDays: number;
  reasons: GapReason[];
  reasonsLabelPTBR: string;
  severity: TrainingGapSeverity | null;
  symptomFreeConfirmed: boolean;
  returnWeightKg: number | null;
  notes: string | null;
  status: TrainingGapStatus;
  returnStartedAt: string | null;
  rampRequiredSessions: number;
  excusedEventsCount: number;
}

export interface DetectedUnexplainedGap {
  startDate: string;
  endDate: string;
  lastActivityDate: string;
  durationDays: number;
  orphanPlannedCount: number;
}

export interface GapReadinessContext {
  isActivePauseToday: boolean;
  isReturnRampActive: boolean;
  rampPhase: 0 | 1 | 2;
  daysSinceLastActivity: number | null;
  hasIllness: boolean;
  symptomFreeConfirmed: boolean;
  reasonsLabelPTBR: string | null;
  loadReductionPct: number;
  setsReductionPct: number;
  rpeCap: number | null;
}

const REASON_LABELS_PTBR: Record<GapReason, string> = {
  travel: 'Viagem / Férias',
  illness: 'Doença',
  injury: 'Lesão / Dor',
  routine: 'Trabalho / Rotina',
  unspecified: 'Pausa / Retorno',
};

const GAP_REASON_SET = new Set<string>(GAP_REASONS);

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function parseGapReasons(raw: unknown): GapReason[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const valid = new Set<GapReason>();
  for (const item of list) {
    if (typeof item === 'string') {
      const normalized = item.trim().toLowerCase();
      if (GAP_REASON_SET.has(normalized)) {
        valid.add(normalized as GapReason);
      }
    }
  }
  if (valid.size === 0) return ['unspecified'];
  // If user selected explicit reasons, strip 'unspecified'
  if (valid.size > 1 && valid.has('unspecified')) {
    valid.delete('unspecified');
  }
  return Array.from(valid);
}

export function formatGapReasonsPTBR(reasons: GapReason[]): string {
  const normalized = parseGapReasons(reasons);
  return normalized.map((r) => REASON_LABELS_PTBR[r]).join(' + ');
}

export function computeGapDurationDays(startDate: string, endDate: string): number {
  if (!isISODate(startDate) || !isISODate(endDate)) return 1;
  return Math.max(1, signedDiffISODays(startDate, endDate) + 1);
}

/**
 * Pure deterministic calculation of physiological return ramp parameters based on
 * gap duration, combined reasons (protective dominance), severity, and weekly training target.
 */
export function computeReturnRampProfile(params: {
  startDate: string;
  endDate: string;
  reasons: unknown;
  severity?: TrainingGapSeverity | null;
  weeklyWorkoutsTarget?: number | null;
}): ReturnRampPhaseProfile {
  const reasons = parseGapReasons(params.reasons);
  const severity = params.severity ?? null;
  const durationDays = computeGapDurationDays(params.startDate, params.endDate);
  const W = clamp(Math.round(params.weeklyWorkoutsTarget ?? 3), 2, 5);

  const hasIllness = reasons.includes('illness');
  const hasInjury = reasons.includes('injury');
  const isSevereIllness = hasIllness && severity === 'moderate_severe';

  // Bucket 0: < 7 days
  if (durationDays < 7) {
    if (isSevereIllness && durationDays >= 4) {
      return {
        requiresRamp: true,
        durationDays,
        durationBucket: 'minimal',
        dominantProfile: 'illness_severe',
        phase1Sessions: 2,
        phase2Sessions: 0,
        totalRequiredSessions: 2,
        phase1: { loadMultiplier: 0.9, setsMultiplier: 0.75, rpeCap: 7.0 },
        phase2: { loadMultiplier: 1.0, setsMultiplier: 1.0, rpeCap: 9.0 },
        runningPaceDecayPercent: 4,
        runningWeek1VolumeScale: 0.75,
        runningWeek2VolumeScale: 1.0,
        prohibitHighIntensityRunningWeek1: true,
      };
    }

    return {
      requiresRamp: false,
      durationDays,
      durationBucket: 'minimal',
      dominantProfile: 'healthy',
      phase1Sessions: 0,
      phase2Sessions: 0,
      totalRequiredSessions: 0,
      phase1: { loadMultiplier: 1.0, setsMultiplier: 1.0, rpeCap: 10.0 },
      phase2: { loadMultiplier: 1.0, setsMultiplier: 1.0, rpeCap: 10.0 },
      runningPaceDecayPercent: 0,
      runningWeek1VolumeScale: 1.0,
      runningWeek2VolumeScale: 1.0,
      prohibitHighIntensityRunningWeek1: false,
    };
  }

  // Bucket 1: Short (7..13 days)
  if (durationDays <= 13) {
    if (hasIllness || hasInjury) {
      const phase2Sessions = Math.max(2, W - 1);
      return {
        requiresRamp: true,
        durationDays,
        durationBucket: 'short',
        dominantProfile: isSevereIllness ? 'illness_severe' : 'illness_mild_or_injury',
        phase1Sessions: W,
        phase2Sessions,
        totalRequiredSessions: W + phase2Sessions,
        phase1: { loadMultiplier: 0.875, setsMultiplier: 0.65, rpeCap: 7.0 },
        phase2: { loadMultiplier: 0.95, setsMultiplier: 0.85, rpeCap: 8.0 },
        runningPaceDecayPercent: 5,
        runningWeek1VolumeScale: 0.65,
        runningWeek2VolumeScale: 0.85,
        prohibitHighIntensityRunningWeek1: true,
      };
    }

    return {
      requiresRamp: true,
      durationDays,
      durationBucket: 'short',
      dominantProfile: 'healthy',
      phase1Sessions: W,
      phase2Sessions: 0,
      totalRequiredSessions: W,
      phase1: { loadMultiplier: 0.925, setsMultiplier: 0.75, rpeCap: 7.5 },
      phase2: { loadMultiplier: 1.0, setsMultiplier: 1.0, rpeCap: 10.0 },
      runningPaceDecayPercent: 2.5,
      runningWeek1VolumeScale: 0.8,
      runningWeek2VolumeScale: 1.0,
      prohibitHighIntensityRunningWeek1: false,
    };
  }

  // Bucket 2: Medium (14..28 days — e.g. 3-4 week break)
  if (durationDays <= 28) {
    if (isSevereIllness) {
      return {
        requiresRamp: true,
        durationDays,
        durationBucket: 'medium',
        dominantProfile: 'illness_severe',
        phase1Sessions: W,
        phase2Sessions: W,
        totalRequiredSessions: W * 2,
        phase1: { loadMultiplier: 0.8, setsMultiplier: 0.5, rpeCap: 6.5 },
        phase2: { loadMultiplier: 0.9, setsMultiplier: 0.75, rpeCap: 7.5 },
        runningPaceDecayPercent: 7.5,
        runningWeek1VolumeScale: 0.55,
        runningWeek2VolumeScale: 0.75,
        prohibitHighIntensityRunningWeek1: true,
      };
    }

    if (hasIllness || hasInjury) {
      return {
        requiresRamp: true,
        durationDays,
        durationBucket: 'medium',
        dominantProfile: 'illness_mild_or_injury',
        phase1Sessions: W,
        phase2Sessions: W,
        totalRequiredSessions: W * 2,
        phase1: { loadMultiplier: 0.85, setsMultiplier: 0.55, rpeCap: 7.0 },
        phase2: { loadMultiplier: 0.925, setsMultiplier: 0.8, rpeCap: 7.5 },
        runningPaceDecayPercent: 6,
        runningWeek1VolumeScale: 0.6,
        runningWeek2VolumeScale: 0.8,
        prohibitHighIntensityRunningWeek1: true,
      };
    }

    return {
      requiresRamp: true,
      durationDays,
      durationBucket: 'medium',
      dominantProfile: 'healthy',
      phase1Sessions: W,
      phase2Sessions: W,
      totalRequiredSessions: W * 2,
      phase1: { loadMultiplier: 0.875, setsMultiplier: 0.65, rpeCap: 7.0 },
      phase2: { loadMultiplier: 0.95, setsMultiplier: 0.85, rpeCap: 8.0 },
      runningPaceDecayPercent: 4.5,
      runningWeek1VolumeScale: 0.7,
      runningWeek2VolumeScale: 0.85,
      prohibitHighIntensityRunningWeek1: true,
    };
  }

  // Bucket 3: Long (>= 29 days)
  return {
    requiresRamp: true,
    durationDays,
    durationBucket: 'long',
    dominantProfile: 'long_layoff',
    phase1Sessions: W,
    phase2Sessions: W,
    totalRequiredSessions: W * 2,
    phase1: { loadMultiplier: 0.75, setsMultiplier: 0.5, rpeCap: 6.5 },
    phase2: { loadMultiplier: 0.875, setsMultiplier: 0.75, rpeCap: 7.5 },
    runningPaceDecayPercent: 10,
    runningWeek1VolumeScale: 0.5,
    runningWeek2VolumeScale: 0.7,
    prohibitHighIntensityRunningWeek1: true,
  };
}

export function createInactiveReturnRampState(): ActiveReturnRampState {
  return {
    isActive: false,
    isPassiveFallback: false,
    gapId: null,
    gapStartDate: null,
    gapEndDate: null,
    returnStartedAt: null,
    durationDays: 0,
    reasons: [],
    reasonsLabelPTBR: '',
    severity: null,
    symptomFreeConfirmed: true,
    hasIllness: false,
    hasInjury: false,
    notes: null,
    phase: 0,
    phaseLabelPTBR: 'Regime Normal',
    completedStrengthSinceReturn: 0,
    phase1Sessions: 0,
    phase2Sessions: 0,
    totalRequiredSessions: 0,
    sessionsRemainingInPhase: 0,
    loadMultiplier: 1.0,
    setsMultiplier: 1.0,
    rpeCap: null,
    runningPaceDecayPercent: 0,
    runningWeek1VolumeScale: 1.0,
    runningWeek2VolumeScale: 1.0,
    prohibitHighIntensityRunningWeek1: false,
    blockAdvancedTechniques: false,
  };
}

/**
 * Resolves the active ReturnRamp state for an athlete given their latest returning gap
 * (or passive unacknowledged gap >= 7 days) and how many strength workouts have been completed since return.
 */
export function resolveActiveReturnRampState(params: {
  today: string;
  gap?: TrainingGapRecordLike | null;
  completedStrengthSinceReturn?: number;
  weeklyWorkoutsTarget?: number | null;
  passiveLastActivityDate?: string | null;
}): ActiveReturnRampState {
  const {
    today,
    gap,
    completedStrengthSinceReturn = 0,
    weeklyWorkoutsTarget,
    passiveLastActivityDate,
  } = params;

  if (gap && gap.status === 'returning') {
    const reasons = parseGapReasons(gap.reasons);
    const profile = computeReturnRampProfile({
      startDate: gap.startDate,
      endDate: gap.endDate,
      reasons,
      severity: gap.severity,
      weeklyWorkoutsTarget,
    });

    if (!profile.requiresRamp) {
      return createInactiveReturnRampState();
    }

    const returnStart =
      gap.returnStartedAt && isISODate(gap.returnStartedAt)
        ? gap.returnStartedAt
        : shiftISODate(gap.endDate, 1);

    const daysSinceReturnStart = Math.max(0, signedDiffISODays(returnStart, today));
    const completed = Math.max(0, completedStrengthSinceReturn);

    // Total ramp graduates when required sessions are done OR 21 days elapsed
    if (completed >= profile.totalRequiredSessions || daysSinceReturnStart >= 21) {
      return createInactiveReturnRampState();
    }

    // Phase 1 expires after phase1Sessions OR >= 10 days (with >=1 session) OR >= 14 days
    const phase1DoneBySessions = completed >= profile.phase1Sessions;
    const phase1DoneByTime =
      (daysSinceReturnStart >= 10 && completed >= 1) || daysSinceReturnStart >= 14;
    const inPhase1 = !phase1DoneBySessions && !phase1DoneByTime;

    if (!inPhase1 && profile.phase2Sessions === 0) {
      return createInactiveReturnRampState();
    }

    const phase: 1 | 2 = inPhase1 ? 1 : 2;
    const phaseParams = inPhase1 ? profile.phase1 : profile.phase2;
    const sessionsRemainingInPhase = inPhase1
      ? Math.max(1, profile.phase1Sessions - completed)
      : Math.max(1, profile.totalRequiredSessions - completed);

    return {
      isActive: true,
      isPassiveFallback: false,
      gapId: gap.id,
      gapStartDate: gap.startDate,
      gapEndDate: gap.endDate,
      returnStartedAt: returnStart,
      durationDays: profile.durationDays,
      reasons,
      reasonsLabelPTBR: formatGapReasonsPTBR(reasons),
      severity: gap.severity ?? null,
      symptomFreeConfirmed: gap.symptomFreeConfirmed,
      hasIllness: reasons.includes('illness'),
      hasInjury: reasons.includes('injury'),
      notes: gap.notes ?? null,
      phase,
      phaseLabelPTBR: inPhase1
        ? 'Rampa Fase 1 — Readaptação'
        : 'Rampa Fase 2 — Reconstrução',
      completedStrengthSinceReturn: completed,
      phase1Sessions: profile.phase1Sessions,
      phase2Sessions: profile.phase2Sessions,
      totalRequiredSessions: profile.totalRequiredSessions,
      sessionsRemainingInPhase,
      loadMultiplier: phaseParams.loadMultiplier,
      setsMultiplier: phaseParams.setsMultiplier,
      rpeCap: phaseParams.rpeCap,
      runningPaceDecayPercent: inPhase1
        ? profile.runningPaceDecayPercent
        : Math.round((profile.runningPaceDecayPercent * 0.5) * 10) / 10,
      runningWeek1VolumeScale: profile.runningWeek1VolumeScale,
      runningWeek2VolumeScale: profile.runningWeek2VolumeScale,
      prohibitHighIntensityRunningWeek1: profile.prohibitHighIntensityRunningWeek1,
      blockAdvancedTechniques: inPhase1,
    };
  }

  // Passive safety net: athlete returned after >= 7 days without acknowledging the gap banner
  if (passiveLastActivityDate && isISODate(passiveLastActivityDate)) {
    const daysOff = signedDiffISODays(passiveLastActivityDate, today);
    if (daysOff >= 7) {
      const startDate = shiftISODate(passiveLastActivityDate, 1);
      const endDate = shiftISODate(today, -1);
      const profile = computeReturnRampProfile({
        startDate,
        endDate,
        reasons: ['unspecified'],
        weeklyWorkoutsTarget,
      });

      if (profile.requiresRamp) {
        return {
          isActive: true,
          isPassiveFallback: true,
          gapId: null,
          gapStartDate: startDate,
          gapEndDate: endDate,
          returnStartedAt: today,
          durationDays: profile.durationDays,
          reasons: ['unspecified'],
          reasonsLabelPTBR: 'Pausa Não Informada (Proteção Automática)',
          severity: null,
          symptomFreeConfirmed: true,
          hasIllness: false,
          hasInjury: false,
          notes: null,
          phase: 1,
          phaseLabelPTBR: 'Proteção Automática — Readaptação',
          completedStrengthSinceReturn: 0,
          phase1Sessions: profile.phase1Sessions,
          phase2Sessions: profile.phase2Sessions,
          totalRequiredSessions: profile.totalRequiredSessions,
          sessionsRemainingInPhase: profile.phase1Sessions,
          loadMultiplier: profile.phase1.loadMultiplier,
          setsMultiplier: profile.phase1.setsMultiplier,
          rpeCap: profile.phase1.rpeCap,
          runningPaceDecayPercent: profile.runningPaceDecayPercent,
          runningWeek1VolumeScale: profile.runningWeek1VolumeScale,
          runningWeek2VolumeScale: profile.runningWeek2VolumeScale,
          prohibitHighIntensityRunningWeek1: profile.prohibitHighIntensityRunningWeek1,
          blockAdvancedTechniques: true,
        };
      }
    }
  }

  return createInactiveReturnRampState();
}

/**
 * Applies deload and/or active ReturnRamp modifiers to a workout prescription using Math.min
 * (NEVER multiplying deload * returnRamp — zero double-discount).
 */
export function applyEffectiveModifiersToPrescription<
  T extends {
    targetSets: number;
    targetRpeMin?: number | null;
    targetRpeMax?: number | null;
    advancedTechnique?: string | null;
  },
>(
  rx: T,
  options: {
    isDeload: boolean;
    returnRamp?: ActiveReturnRampState | null;
  }
): T {
  const { isDeload, returnRamp } = options;
  const rampActive = Boolean(returnRamp?.isActive);

  if (!isDeload && !rampActive) {
    return rx;
  }

  const effectiveSetsMult = Math.min(
    isDeload ? 0.5 : 1.0,
    rampActive && returnRamp ? returnRamp.setsMultiplier : 1.0
  );

  const nextSets =
    effectiveSetsMult < 1.0
      ? rx.targetSets >= 3
        ? Math.max(2, Math.round(rx.targetSets * effectiveSetsMult))
        : Math.max(1, Math.round(rx.targetSets * effectiveSetsMult))
      : rx.targetSets;

  let nextRpeMin = rx.targetRpeMin ?? null;
  let nextRpeMax = rx.targetRpeMax ?? null;

  if (isDeload) {
    nextRpeMin =
      nextRpeMin != null ? Math.max(5.0, Number((nextRpeMin - 2.0).toFixed(1))) : 5.5;
    nextRpeMax =
      nextRpeMax != null ? Math.max(6.0, Number((nextRpeMax - 2.0).toFixed(1))) : 6.5;
  }

  if (rampActive && returnRamp?.rpeCap != null) {
    const cap = returnRamp.rpeCap;
    if (nextRpeMax != null) {
      nextRpeMax = Math.min(nextRpeMax, cap);
    } else {
      nextRpeMax = cap;
    }
    if (nextRpeMin != null) {
      nextRpeMin = Math.min(nextRpeMin, Math.max(5.0, Number((cap - 0.5).toFixed(1))));
    } else {
      nextRpeMin = Math.max(5.0, Number((cap - 1.0).toFixed(1)));
    }
  }

  const blockTech = isDeload || Boolean(rampActive && returnRamp?.blockAdvancedTechniques);

  return {
    ...rx,
    targetSets: nextSets,
    targetRpeMin: nextRpeMin,
    targetRpeMax: nextRpeMax,
    advancedTechnique: blockTech ? null : rx.advancedTechnique,
  };
}

/**
 * Computes a return-adjusted 5K pace (slower by `paceDecayPercent`) and derived VDOT guidance.
 */
export function computeReturnAdjustedRunningPace(
  pace5kSec: number,
  paceDecayPercent: number
): number {
  if (!pace5kSec || pace5kSec <= 0 || paceDecayPercent <= 0) return pace5kSec;
  return Math.round(pace5kSec * (1 + paceDecayPercent / 100));
}

const HIGH_INTENSITY_SESSION_TYPES = new Set([
  'intervals',
  'tempo',
  'race_pace',
  'hill_repeats',
  'fartlek',
  'progression',
]);

const HIGH_INTENSITY_SEGMENT_TYPES = new Set([
  'interval',
  'tempo',
  'race_pace',
]);

/**
 * Deterministic post-generation sanitizer for RunningPlanOutput when returning from a gap
 * with `prohibitHighIntensityRunningWeek1 === true`.
 *
 * Guarantees Week 1 stays aerobic (Zone 1-2, no track intervals/tempo/hills) without applying
 * a second distance cut when the AI already kept Week 1 volume within `week1MaxAllowedKm`.
 */
export function sanitizeRunningPlanForReturnRamp(
  planOutput: RunningPlanOutput,
  returnRamp: ActiveReturnRampState | null | undefined,
  options?: {
    baselinePace5kSec?: number | null;
    baselineWeeklyVolumeKm?: number | null;
  }
): {
  planOutput: RunningPlanOutput;
  modifiedSessionsCount: number;
  modifications: string[];
} {
  if (!returnRamp?.isActive || !returnRamp.prohibitHighIntensityRunningWeek1) {
    return { planOutput, modifiedSessionsCount: 0, modifications: [] };
  }

  const baseline5kPace =
    options?.baselinePace5kSec && options.baselinePace5kSec > 0
      ? options.baselinePace5kSec
      : 360;
  const adjusted5kPace = computeReturnAdjustedRunningPace(
    baseline5kPace,
    returnRamp.runningPaceDecayPercent
  );
  // Easy pace floor (Jack Daniels E-pace lower bound ~1.15x adjusted 5K pace)
  const returnEasyPaceMinSec = Math.round(adjusted5kPace * 1.15);
  const returnEasyPaceMaxSec = Math.round(adjusted5kPace * 1.28);

  const week1Sessions = planOutput.plan.sessions.filter((s) => s.weekNumber === 1);
  const week1CurrentTotalKm = week1Sessions.reduce(
    (sum, s) => sum + (s.totalDistanceKm || 0),
    0
  );
  // NEVER fall back to planOutput.plan.weeklyTargetKm (the AI may already have scaled it down).
  const baselineWeeklyKm =
    options?.baselineWeeklyVolumeKm && options.baselineWeeklyVolumeKm > 0
      ? options.baselineWeeklyVolumeKm
      : null;
  const week1MaxAllowedKm =
    baselineWeeklyKm != null
      ? Math.round(baselineWeeklyKm * returnRamp.runningWeek1VolumeScale * 1.1 * 10) / 10
      : null;
  const shouldScaleWeek1Volume =
    week1MaxAllowedKm != null &&
    week1MaxAllowedKm > 0 &&
    week1CurrentTotalKm > week1MaxAllowedKm &&
    week1CurrentTotalKm > 0;
  const volumeScaleRatio = shouldScaleWeek1Volume
    ? Math.max(0.45, Math.min(1.0, (week1MaxAllowedKm as number) / week1CurrentTotalKm))
    : 1.0;

  let modifiedSessionsCount = 0;
  const modifications: string[] = [];

  const sanitizedSessions = planOutput.plan.sessions.map((session) => {
    if (session.weekNumber !== 1) return session;

    let sessionModified = false;
    let nextSessionType = session.sessionType;
    let nextTitle = session.title;
    let nextTargetHrZone = session.targetHrZone;
    let nextTargetPaceSec = session.targetPaceSec;
    let nextDistanceKm = session.totalDistanceKm;
    let nextDurationMin = session.totalDurationMin;
    let nextNotes = session.notes;
    let nextSegments = session.segments.map((seg) => ({ ...seg }));

    if (HIGH_INTENSITY_SESSION_TYPES.has(session.sessionType)) {
      sessionModified = true;
      modifications.push(
        `Semana 1 ("${session.title}") convertida de '${session.sessionType}' para 'easy' (Zona 2) pela Rampa de Retorno.`
      );
      nextSessionType = 'easy';
      nextTitle = session.title.replace(
        /(tiros|intervalos|interval|tempo|limiar|subidas|hill|fartlek|progressiv[ao]|ritmo de prova|race pace)/gi,
        'Rodagem Leve (Readaptação)'
      );
      if (!/readapta[cç][aã]o|leve|easy|aer[oó]bic/i.test(nextTitle)) {
        nextTitle = `${nextTitle} — Readaptação Z2`;
      }
      nextTargetHrZone = 'Zona 2 (Base Aeróbica / Readaptação)';
      nextTargetPaceSec = Math.max(nextTargetPaceSec ?? 0, returnEasyPaceMinSec);
      nextNotes = `[Rampa de Retorno — Semana 1] Sessão adaptada para esforço aeróbico confortável (Zona 1–2 / conversacional). Priorize percepção de esforço leve e encerre se houver fadiga excessiva. ${session.notes || ''}`.trim();

      const hasHighIntensitySeg = nextSegments.some((seg) =>
        HIGH_INTENSITY_SEGMENT_TYPES.has(seg.type)
      );
      if (hasHighIntensitySeg) {
        const steadyDist = Math.max(2, Math.round(nextDistanceKm * 10) / 10);
        nextSegments = [
          {
            type: 'steady',
            distanceKm: steadyDist,
            durationMin: nextDurationMin,
            paceRangeSec: [returnEasyPaceMinSec, returnEasyPaceMaxSec],
            hrZone: 'Zona 2',
            notes: 'Rodagem leve contínua em esforço conversacional (Rampa de Retorno Semana 1).',
          },
        ];
      }
    }

    // Always clamp target pace AND every Week 1 segment paceRangeSec to safe aerobic bounds
    if (nextTargetPaceSec != null && nextTargetPaceSec < returnEasyPaceMinSec) {
      sessionModified = true;
      nextTargetPaceSec = returnEasyPaceMinSec;
    }

    nextSegments = nextSegments.map((seg) => {
      if (
        seg.paceRangeSec &&
        Array.isArray(seg.paceRangeSec) &&
        seg.paceRangeSec.length === 2 &&
        seg.paceRangeSec[0] < returnEasyPaceMinSec
      ) {
        sessionModified = true;
        return {
          ...seg,
          hrZone: HIGH_INTENSITY_SESSION_TYPES.has(session.sessionType) ? 'Zona 2' : seg.hrZone,
          paceRangeSec: [
            returnEasyPaceMinSec,
            Math.max(seg.paceRangeSec[1], returnEasyPaceMaxSec),
          ] as [number, number],
        };
      }
      return seg;
    });

    if (shouldScaleWeek1Volume) {
      sessionModified = true;
      const scaledDist = Math.max(2, Math.round(nextDistanceKm * volumeScaleRatio * 10) / 10);
      const scaledDur = Math.max(15, Math.round(nextDurationMin * volumeScaleRatio));
      nextDistanceKm = scaledDist;
      nextDurationMin = scaledDur;
      // Scale all segments proportionally so segment sums match session totalDistanceKm
      if (nextSegments.length === 1 && nextSegments[0].distanceKm != null) {
        nextSegments = [
          {
            ...nextSegments[0],
            distanceKm: scaledDist,
            durationMin: scaledDur,
          },
        ];
      } else {
        nextSegments = nextSegments.map((seg) => {
          const updated = { ...seg };
          if (typeof seg.distanceKm === 'number' && seg.distanceKm > 0) {
            updated.distanceKm = Math.max(0.2, Math.round(seg.distanceKm * volumeScaleRatio * 10) / 10);
          }
          if (typeof seg.distanceM === 'number' && seg.distanceM > 0) {
            updated.distanceM = Math.max(100, Math.round((seg.distanceM * volumeScaleRatio) / 50) * 50);
          }
          if (typeof seg.durationMin === 'number' && seg.durationMin > 0) {
            updated.durationMin = Math.max(3, Math.round(seg.durationMin * volumeScaleRatio));
          }
          return updated;
        });
      }
    }

    if (sessionModified) {
      modifiedSessionsCount += 1;
    }

    return {
      ...session,
      sessionType: nextSessionType,
      title: nextTitle,
      totalDistanceKm: nextDistanceKm,
      totalDurationMin: nextDurationMin,
      targetPaceSec: nextTargetPaceSec,
      targetHrZone: nextTargetHrZone,
      segments: nextSegments,
      notes: nextNotes,
    };
  });

  if (shouldScaleWeek1Volume) {
    modifications.push(
      `Volume da Semana 1 ajustado de ${Math.round(week1CurrentTotalKm * 10) / 10} km para respeitar o teto de readaptação (${week1MaxAllowedKm} km).`
    );
  }

  return {
    planOutput: {
      ...planOutput,
      plan: {
        ...planOutput.plan,
        sessions: sanitizedSessions,
      },
    },
    modifiedSessionsCount,
    modifications,
  };
}

/**
 * Generates an inclusive list of ISO dates between startDate and endDate (bounded safely to 366 days).
 */
export function expandISODateRange(startDate: string, endDate: string): string[] {
  if (!isISODate(startDate) || !isISODate(endDate) || endDate < startDate) {
    return [];
  }
  const totalDays = Math.min(366, signedDiffISODays(startDate, endDate) + 1);
  const dates: string[] = [];
  for (let i = 0; i < totalDays; i += 1) {
    dates.push(shiftISODate(startDate, i));
  }
  return dates;
}
