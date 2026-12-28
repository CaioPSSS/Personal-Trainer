/**
 * Deterministic Progressive Overload Engine
 *
 * Implements 100% pure, rule-based mathematical progression for strength training.
 * Evaluates completed sets against target rep range, RPE, and failure flags
 * to compute optimal working load progression without AI hallucinations.
 */

export interface CompletedSet {
  setNumber: number;
  loadKg: number;
  reps: number;
  rpe?: number | null;
  isFailure?: boolean;
}

export interface PreviousExercisePerformance {
  exerciseName: string;
  movementPattern?: string | null;
  isCompound: boolean;
  targetRepMin: number;
  targetRepMax: number;
  targetRpeMin: number;
  targetRpeMax: number;
  isDeload?: boolean;
  returnRamp?: {
    phase: 1 | 2;
    loadMultiplier: number;
    preGapMaxLoadKg?: number | null;
    hasPostReturnExecution?: boolean;
    reasonLabel?: string;
  } | null;
  completedSets: CompletedSet[];
}

export interface LoadProgressionResult {
  suggestedLoadKg: number;
  previousMaxLoadKg: number;
  progressionReason: string;
  deltaKg: number;
  action: 'increment' | 'maintain' | 'micro_adjust' | 'deload' | 'return_ramp';
}

export interface ExercisePreviousPerformanceData {
  lastLoadKg: number;
  suggestedLoadKg: number;
  deltaKg: number;
  lastReps: number;
  lastRpe: number | null;
  action: 'increment' | 'maintain' | 'micro_adjust' | 'deload' | 'return_ramp';
  reason: string;
  progressionReason?: string;
}

/**
 * Rounds a weight value to the nearest 0.5 kg gym plate increment.
 */
export function roundToHalfKg(value: number): number {
  if (typeof value !== 'number' || isNaN(value) || !isFinite(value)) {
    return 0;
  }
  return Math.round(value * 2) / 2;
}

/**
 * Normalizes a string by stripping accents and lowercasing.
 */
function normalizeString(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Classifies whether an exercise is a multi-joint compound movement
 * or a single-joint isolation movement based on movement pattern and exercise name.
 */
export function isCompoundExercise(exerciseName: string, movementPattern?: string | null): boolean {
  const compoundPatterns = [
    'squat',
    'hinge',
    'lunge',
    'horizontal_push',
    'vertical_push',
    'horizontal_pull',
    'vertical_pull',
    'hip_thrust',
    'olympic_lift',
  ];

  const isolationPatterns = [
    'knee_extension',
    'knee_flexion',
    'calf_raise',
    'biceps_curl',
    'triceps_extension',
    'lateral_raise',
    'chest_fly',
    'rear_delt_fly',
    'isolation',
    'core',
    'abs',
  ];

  if (movementPattern) {
    const normPattern = normalizeString(movementPattern);
    if (compoundPatterns.some((cp) => normPattern.includes(cp))) {
      return true;
    }
    if (isolationPatterns.some((ip) => normPattern.includes(ip))) {
      return false;
    }
  }

  const normName = normalizeString(exerciseName);

  const isolationKeywords = [
    'extensora',
    'flexora',
    'panturrilha',
    'calf',
    'elevacao lateral',
    'lateral raise',
    'rosca',
    'curl',
    'triceps',
    'crucifixo',
    'fly',
    'peck deck',
    'voador',
    'pullover',
    'abducao',
    'aducao',
    'elevacao frontal',
    'abdominal',
    'prancha',
  ];

  if (isolationKeywords.some((kw) => normName.includes(kw))) {
    return false;
  }

  const compoundKeywords = [
    'agachamento',
    'squat',
    'leg press',
    'hack',
    'stiff',
    'levantamento terra',
    'terra',
    'deadlift',
    'supino',
    'bench press',
    'desenvolvimento',
    'overhead press',
    'military press',
    'remada',
    'puxada',
    'barra fixa',
    'chin up',
    'pull up',
    'dips',
    'paralela',
    'afundo',
    'passada',
    'lunge',
    'bulgarian',
    'bulgaro',
    'hip thrust',
    'elevacao pelvica',
    'clean',
    'snatch',
  ];

  if (compoundKeywords.some((kw) => normName.includes(kw))) {
    return true;
  }

  // Conservative fallback when movement pattern cannot be identified: use smaller isolation increments (+1.0kg)
  return false;
}

/**
 * Pure deterministic calculation of progressive overload.
 *
 * Rules:
 * 1. First session / no history: suggestedLoad = 0, deltaKg = 0, action = 'maintain'.
 * 2. Bodyweight only (loadKg = 0): suggestedLoad = 0, deltaKg = 0, action = 'maintain'.
 * 3. Fatigue / Failure hold (R < targetMin OR RPE >= 9.5 OR isFailure): maintain load (delta 0).
 * 4. Progressive overload increment (R >= targetMax AND RPE <= 8):
 *    - Compound: +2.5kg (or +5.0kg if R > targetMax + 1 and RPE <= 7.0)
 *    - Isolation: +1.0kg (or +2.0kg if R > targetMax + 1 and RPE <= 7.0)
 * 5. Technical consolidation (targetMin <= R <= targetMax AND 8.0 <= RPE <= 9.0): maintain load (delta 0).
 * 6. Within rep range with RPE < 8: maintain load to build reps up to targetMax.
 */
export function calculateProgressiveOverload(perf: PreviousExercisePerformance): LoadProgressionResult {
  const {
    exerciseName,
    movementPattern,
    isCompound: inputIsCompound,
    targetRepMin,
    targetRepMax,
    targetRpeMax,
    completedSets,
  } = perf;

  // Resolve compound vs isolation classification
  const isCompound = inputIsCompound || isCompoundExercise(exerciseName, movementPattern);

  // 1. Filter valid completed sets
  const validSets = (completedSets || []).filter((s) => s && s.reps > 0);

  if (validSets.length === 0) {
    return {
      suggestedLoadKg: 0,
      previousMaxLoadKg: 0,
      deltaKg: 0,
      action: 'maintain',
      progressionReason: 'Primeira execução do exercício. Defina a carga inicial.',
    };
  }

  // Check if all sets are bodyweight without external load
  const setsWithLoad = validSets.filter((s) => typeof s.loadKg === 'number' && s.loadKg > 0);
  if (setsWithLoad.length === 0) {
    return {
      suggestedLoadKg: 0,
      previousMaxLoadKg: 0,
      deltaKg: 0,
      action: 'maintain',
      progressionReason: 'Exercício com peso corporal. Progredir repetições ou adicionar sobrecarga externa.',
    };
  }

  // 2. Identify top set: highest load, breaking ties with highest reps
  const topSet = setsWithLoad.reduce((best, cur) => {
    if (cur.loadKg > best.loadKg) return cur;
    if (cur.loadKg === best.loadKg && cur.reps > best.reps) return cur;
    return best;
  }, setsWithLoad[0]);

  const previousMaxLoadKg = roundToHalfKg(topSet.loadKg);
  const reps = topSet.reps;
  const effectiveRpe =
    typeof topSet.rpe === 'number' && !isNaN(topSet.rpe) && topSet.rpe > 0
      ? topSet.rpe
      : (targetRpeMax ?? 8.0);
  const hasAnyFailure = validSets.some((s) => s.isFailure === true);

  // Active Return Ramp (with anti-double-discount against isDeload and anti-regression from Phase 1 -> Phase 2)
  if (perf.returnRamp) {
    const effectiveMult = Math.min(
      perf.isDeload ? 0.85 : 1.0,
      Math.max(0.5, Math.min(1.0, perf.returnRamp.loadMultiplier))
    );
    const pctReduction = Math.round((1 - effectiveMult) * 100);
    const label = perf.returnRamp.reasonLabel || `Rampa Fase ${perf.returnRamp.phase}`;

    if (perf.returnRamp.hasPostReturnExecution) {
      const preGapLoad =
        perf.returnRamp.preGapMaxLoadKg && perf.returnRamp.preGapMaxLoadKg > 0
          ? roundToHalfKg(perf.returnRamp.preGapMaxLoadKg)
          : null;

      if (hasAnyFailure || effectiveRpe >= 9.0 || reps < targetRepMin) {
        return {
          suggestedLoadKg: previousMaxLoadKg,
          previousMaxLoadKg,
          deltaKg: 0,
          action: 'return_ramp',
          progressionReason: `${label}: esforço elevado na sessão anterior de retorno. Mantendo ${previousMaxLoadKg} kg para consolidar antes de avançar.`,
        };
      }

      if (preGapLoad !== null) {
        const targetRampLoad = Math.max(0.5, roundToHalfKg(preGapLoad * effectiveMult));
        const suggestedLoadKg = Math.max(previousMaxLoadKg, targetRampLoad);
        const deltaKg = roundToHalfKg(suggestedLoadKg - previousMaxLoadKg);
        return {
          suggestedLoadKg,
          previousMaxLoadKg,
          deltaKg,
          action: 'return_ramp',
          progressionReason: `${label}: progressão ancorada no pré-hiato (${preGapLoad} kg × ${Math.round(effectiveMult * 100)}% → ${suggestedLoadKg} kg).`,
        };
      }

      // Exercise was debuted after returning (no pre-gap baseline): hold weight safely without re-cutting it
      return {
        suggestedLoadKg: previousMaxLoadKg,
        previousMaxLoadKg,
        deltaKg: 0,
        action: 'return_ramp',
        progressionReason: `${label}: exercício iniciado no retorno. Mantendo ${previousMaxLoadKg} kg com execução limpa e RPE controlado.`,
      };
    }

    // First post-gap exposure: apply multiplier once to the pre-gap working load
    const rampedLoadKg = Math.max(0.5, roundToHalfKg(previousMaxLoadKg * effectiveMult));
    const deltaKg = roundToHalfKg(rampedLoadKg - previousMaxLoadKg);
    return {
      suggestedLoadKg: rampedLoadKg,
      previousMaxLoadKg,
      deltaKg,
      action: 'return_ramp',
      progressionReason: `${label}: ajuste protetor de -${pctReduction}% (${previousMaxLoadKg} kg → ${rampedLoadKg} kg) para readaptação neuromuscular sem DMT severa.`,
    };
  }

  // Active Deload Week: reduce working load (~15%) rounded to nearest 0.5kg plate increment
  if (perf.isDeload) {
    const deloadLoadKg = Math.max(0.5, roundToHalfKg(previousMaxLoadKg * 0.85));
    const deltaKg = roundToHalfKg(deloadLoadKg - previousMaxLoadKg);
    return {
      suggestedLoadKg: deloadLoadKg,
      previousMaxLoadKg,
      deltaKg,
      action: 'deload',
      progressionReason: `Semana de Deload ativa: redução de ~15% na carga (${previousMaxLoadKg} kg → ${deloadLoadKg} kg) para recuperação neuromuscular.`,
    };
  }

  // Guard against severe multi-set rep drop-off even when the first top set hit targetMax
  const workingSets = setsWithLoad.filter((s) => s.loadKg >= topSet.loadKg * 0.85);
  if (workingSets.length >= 2) {
    const minWorkingReps = Math.min(...workingSets.map((s) => s.reps));
    const avgWorkingReps =
      workingSets.reduce((sum, s) => sum + s.reps, 0) / workingSets.length;
    const sharpDropFloor = Math.max(1, targetRepMin - 2);
    if (minWorkingReps < sharpDropFloor || avgWorkingReps < targetRepMin) {
      return {
        suggestedLoadKg: previousMaxLoadKg,
        previousMaxLoadKg,
        deltaKg: 0,
        action: 'maintain',
        progressionReason: `Queda de rendimento nas séries subsequentes (mín ${minWorkingReps} / média ${avgWorkingReps.toFixed(1)} reps < faixa alvo ${targetRepMin}-${targetRepMax}). Consolidando ${previousMaxLoadKg}kg até estabilizar todas as séries.`,
      };
    }
  }

  // 3. Rule 3: Fatigue / Failure hold
  // If reps are below target minimum, RPE reached 9.5+, or any set hit mechanical failure
  if (reps < targetRepMin || effectiveRpe >= 9.5 || hasAnyFailure) {
    return {
      suggestedLoadKg: previousMaxLoadKg,
      previousMaxLoadKg,
      deltaKg: 0,
      action: 'maintain',
      progressionReason:
        'Esforço no limite ou repetições abaixo do piso. Manter carga para recuperação neuromuscular antes de novo incremento.',
    };
  }

  // 4. Rule 1: Progressive Overload Increment
  // Rep ceiling reached with good reserve (RPE <= 8.0) and no premature failure
  if (reps >= targetRepMax && effectiveRpe <= 8.0) {
    let delta = 0;
    if (isCompound) {
      // If reps exceeded ceiling with very low effort (RPE <= 7.0), award higher jump (+5.0kg)
      delta = reps > targetRepMax + 1 && effectiveRpe <= 7.0 ? 5.0 : 2.5;
    } else {
      // Isolation movements: +1.0kg to +2.0kg
      delta = reps > targetRepMax + 1 && effectiveRpe <= 7.0 ? 2.0 : 1.0;
    }

    const suggestedLoadKg = roundToHalfKg(previousMaxLoadKg + delta);
    return {
      suggestedLoadKg,
      previousMaxLoadKg,
      deltaKg: delta,
      action: 'increment',
      progressionReason: `Meta de repetições atingida com reserva de esforço (RPE ≤ 8). Sobrecarga progressiva recomendada: +${delta} kg.`,
    };
  }

  // 5. Rule 2: Technical Consolidation (RPE 8.0 - 9.0 within rep range)
  if (reps >= targetRepMin && reps <= targetRepMax && effectiveRpe >= 8.0 && effectiveRpe <= 9.0) {
    return {
      suggestedLoadKg: previousMaxLoadKg,
      previousMaxLoadKg,
      deltaKg: 0,
      action: 'maintain',
      progressionReason:
        'Carga desafiadora dentro da faixa alvo (RPE 8-9). Manter carga para consolidação técnica e ganho de repetições.',
    };
  }

  // 6. Default / Double Progression: reps within range with low RPE (< 8.0) but reps < targetRepMax
  // Maintain load and encourage athlete to build repetitions towards rep ceiling
  return {
    suggestedLoadKg: previousMaxLoadKg,
    previousMaxLoadKg,
    deltaKg: 0,
    action: 'maintain',
    progressionReason:
      'Meta mínima atingida com boa reserva. Progredir repetições em direção ao topo da faixa antes de subir a carga.',
  };
}

/**
 * Applies active deload volume/intensity reductions (~50% sets, -2.0 RPE, no failure techniques)
 * without mutating the underlying persisted prescription object.
 */
export function applyDeloadToPrescription<
  T extends {
    targetSets: number;
    targetRpeMin?: number | null;
    targetRpeMax?: number | null;
    advancedTechnique?: string | null;
  },
>(rx: T, isDeload: boolean): T {
  if (!isDeload) {
    return rx;
  }

  return {
    ...rx,
    targetSets: Math.max(1, Math.round(rx.targetSets * 0.5)),
    targetRpeMin:
      rx.targetRpeMin != null ? Math.max(5.0, Number((rx.targetRpeMin - 2.0).toFixed(1))) : 5.5,
    targetRpeMax:
      rx.targetRpeMax != null ? Math.max(6.0, Number((rx.targetRpeMax - 2.0).toFixed(1))) : 6.5,
    advancedTechnique: null,
  };
}
