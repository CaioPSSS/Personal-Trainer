/**
 * Scientific Calorie Estimation Engine for Resistance / Strength Training
 *
 * Implements a 3-layer hybrid model based on peer-reviewed exercise physiology:
 * - Layer 1: Mechanical & metabolic work per set (Lytle & Crouse 2019, Reis 2017, Scott 2011)
 * - Layer 2: Inter-set recovery oxygen consumption & basal active expenditure (Abboud 2013)
 * - Layer 3: Excess Post-Exercise Oxygen Consumption (EPOC / Afterburn) (LaForgia 2006, Børsheim 2003)
 */

export interface SetCalorieInput {
  setNumber?: number;
  reps: number;
  loadKg?: number | null;
  rpe?: number | null;
}

export interface ExerciseCalorieInput {
  exerciseName: string;
  movementPattern?: string | null;
  sets: SetCalorieInput[];
}

export interface StrengthSessionCalorieInput {
  athleteWeightKg: number;
  durationMinutes?: number | null;
  sessionRpe?: number | null;
  exercises: ExerciseCalorieInput[];
}

export interface ExerciseCalorieBreakdown {
  exerciseName: string;
  movementCategory: string;
  exerciseMultiplier: number;
  totalVolumeLoadKg: number;
  setCount: number;
  totalReps: number;
  caloriesBurned: number;
}

export interface StrengthCalorieResult {
  totalCalories: number;
  netCalories: number;
  restingCalories: number;
  mechanicalWorkCalories: number;
  interSetCalories: number;
  epocCalories: number;
  totalVolumeLoadKg: number;
  totalSets: number;
  totalReps: number;
  epocFactor: number;
  perExercise: ExerciseCalorieBreakdown[];
}

/**
 * Maps exercise name and movement pattern to biomechanical category and energy multiplier.
 * Reis et al. (2017) demonstrated that lower-body multi-joint movements recruit substantially
 * more active muscle mass than single-joint upper-body movements.
 */
export function getExerciseCategoryAndMultiplier(
  exerciseName: string,
  movementPattern?: string | null
): { category: string; multiplier: number } {
  const name = exerciseName.toLowerCase();
  const pattern = (movementPattern || '').toLowerCase();

  // 1. Lower Body Compound (1.35x)
  if (
    pattern.includes('squat') ||
    pattern.includes('hip_hinge') ||
    pattern.includes('lunge') ||
    pattern.includes('legs_compound') ||
    name.includes('agachamento') ||
    name.includes('squat') ||
    name.includes('leg press') ||
    name.includes('hack') ||
    name.includes('stiff') ||
    name.includes('terra') ||
    name.includes('deadlift') ||
    name.includes('passada') ||
    name.includes('afundo') ||
    name.includes('bulgaro') ||
    name.includes('búlgaro') ||
    name.includes('hip thrust') ||
    name.includes('elevacao pelvica') ||
    name.includes('elevação pélvica')
  ) {
    return { category: 'compound_lower', multiplier: 1.35 };
  }

  // 2. Core / Abdominals (0.60x)
  if (
    pattern.includes('core') ||
    pattern.includes('abs') ||
    name.includes('abdominal') ||
    name.includes('crunch') ||
    name.includes('prancha') ||
    name.includes('plank') ||
    name.includes('ab coaster')
  ) {
    return { category: 'core', multiplier: 0.6 };
  }

  // 3. Lower Body Isolation (0.80x)
  if (
    pattern.includes('isolation_lower') ||
    name.includes('extensora') ||
    name.includes('flexora') ||
    name.includes('adutora') ||
    name.includes('abdutora') ||
    name.includes('panturrilha') ||
    name.includes('gemeos') ||
    name.includes('gêmeos') ||
    name.includes('soleo') ||
    name.includes('sóleo') ||
    name.includes('calf')
  ) {
    return { category: 'isolation_lower', multiplier: 0.8 };
  }

  // 4. Upper Body Compound (Explicit check before isolation so "Puxada Frontal" stays compound_upper)
  if (
    pattern.includes('compound_push') ||
    pattern.includes('compound_pull') ||
    pattern.includes('horizontal_push') ||
    pattern.includes('horizontal_pull') ||
    pattern.includes('vertical_push') ||
    pattern.includes('vertical_pull') ||
    name.includes('puxada') ||
    name.includes('pulldown') ||
    name.includes('remada') ||
    name.includes('row') ||
    name.includes('barra fixa') ||
    name.includes('pull-up') ||
    name.includes('chin-up') ||
    name.includes('supino') ||
    name.includes('bench') ||
    name.includes('desenvolvimento') ||
    name.includes('militar') ||
    name.includes('overhead') ||
    name.includes('paralela') ||
    name.includes('mergulho') ||
    name.includes('dip') ||
    name.includes('flexao') ||
    name.includes('flexão') ||
    name.includes('push-up')
  ) {
    return { category: 'compound_upper', multiplier: 1.0 };
  }

  // 5. Upper Body Isolation (0.65x)
  if (
    pattern.includes('isolation') ||
    name.includes('rosca') ||
    name.includes('biceps') ||
    name.includes('bíceps') ||
    name.includes('triceps') ||
    name.includes('tríceps') ||
    name.includes('elevacao lateral') ||
    name.includes('elevação lateral') ||
    name.includes('lateral raise') ||
    name.includes('elevacao frontal') ||
    name.includes('elevação frontal') ||
    name.includes('front raise') ||
    name.includes('crucifixo') ||
    name.includes('voador inverso') ||
    name.includes('peck deck inverso')
  ) {
    return { category: 'isolation_upper', multiplier: 0.65 };
  }

  // 6. Upper Body Compound (Default baseline: 1.00x)
  return { category: 'compound_upper', multiplier: 1.0 };
}

/**
 * Mechanical leverage factor for angled sleds/machines (e.g., Leg Press 45 at sin(45 deg) ~ 0.70
 * minus sled rail assistance -> ~0.50 effective mechanical work vs free barbell squats).
 */
function resolveMechanicalLoadFactor(exerciseName: string): number {
  const name = exerciseName.toLowerCase();
  if (
    name.includes('leg press') ||
    name.includes('hack') ||
    name.includes('panturrilha') ||
    name.includes('gemeos') ||
    name.includes('gêmeos') ||
    name.includes('soleo') ||
    name.includes('sóleo') ||
    name.includes('calf')
  ) {
    return 0.5;
  }
  return 1.0;
}

/**
 * Calculates effective load for bodyweight movements when no external load is specified.
 */
function resolveEffectiveSetLoad(
  exerciseName: string,
  declaredLoad: number | null | undefined,
  athleteWeightKg: number
): number {
  if (declaredLoad != null && declaredLoad > 0) {
    return declaredLoad;
  }

  const name = exerciseName.toLowerCase();
  if (name.includes('barra fixa') || name.includes('pull-up') || name.includes('chin-up')) {
    return athleteWeightKg * 1.0;
  }
  if (name.includes('paralela') || name.includes('dip')) {
    return athleteWeightKg * 0.85;
  }
  if (name.includes('flexao') || name.includes('flexão') || name.includes('push-up')) {
    return athleteWeightKg * 0.65;
  }
  if (
    name.includes('agachamento') ||
    name.includes('squat') ||
    name.includes('passada') ||
    name.includes('afundo') ||
    name.includes('bulgaro') ||
    name.includes('búlgaro')
  ) {
    return athleteWeightKg * 0.65;
  }
  if (name.includes('prancha') || name.includes('plank')) {
    return athleteWeightKg * 0.5;
  }

  return declaredLoad || 0;
}

/**
 * Computes estimated calorie expenditure (Gross and Net) for a strength training session.
 */
export function calculateStrengthCalories(
  input: StrengthSessionCalorieInput
): StrengthCalorieResult {
  const weight = Math.max(30, input.athleteWeightKg || 75);
  const durationMin = Math.max(10, input.durationMinutes || 60);
  const sessionRpe = Math.min(10, Math.max(1, input.sessionRpe || 7.5));

  // Allometric scale factor based on metabolic body size: (weight / 75)^0.75
  const allometricScale = Math.pow(weight / 75.0, 0.75);

  let totalVolumeLoadKg = 0;
  let totalSets = 0;
  let totalReps = 0;
  let mechanicalWorkCaloriesRaw = 0;

  const perExercise: ExerciseCalorieBreakdown[] = [];

  for (const ex of input.exercises) {
    const { category, multiplier: exerciseMultiplier } = getExerciseCategoryAndMultiplier(
      ex.exerciseName,
      ex.movementPattern
    );
    const mechanicalFactor = resolveMechanicalLoadFactor(ex.exerciseName);

    let exerciseVolumeLoad = 0;
    let exerciseReps = 0;
    let exerciseSets = 0;
    let exerciseCaloriesRaw = 0;

    for (const set of ex.sets) {
      const reps = Number(set.reps || 0);
      if (!Number.isFinite(reps) || reps <= 0) {
        continue;
      }
      const effectiveLoad = resolveEffectiveSetLoad(ex.exerciseName, set.loadKg, weight);
      const rpe = Math.min(10, Math.max(5, set.rpe ?? sessionRpe));

      const volumeLoad = reps * effectiveLoad;
      exerciseVolumeLoad += volumeLoad;
      exerciseReps += reps;
      exerciseSets += 1;

      // Base energetic cost of the set: reps movement baseline + mechanical-adjusted volume-load work
      const baseCal = reps * 0.3 + volumeLoad * mechanicalFactor * 0.014;

      // RPE multiplier: 0.70 + (RPE * 0.05) -> RPE 6 = 1.00, RPE 8 = 1.10, RPE 10 = 1.20
      const rpeMultiplier = 0.7 + rpe * 0.05;

      const setCalories = baseCal * exerciseMultiplier * rpeMultiplier * allometricScale;
      exerciseCaloriesRaw += setCalories;
    }

    if (exerciseSets === 0) {
      continue;
    }

    totalVolumeLoadKg += exerciseVolumeLoad;
    totalReps += exerciseReps;
    totalSets += exerciseSets;
    mechanicalWorkCaloriesRaw += exerciseCaloriesRaw;

    perExercise.push({
      exerciseName: ex.exerciseName,
      movementCategory: category,
      exerciseMultiplier,
      totalVolumeLoadKg: Math.round(exerciseVolumeLoad),
      setCount: exerciseSets,
      totalReps: exerciseReps,
      caloriesBurned: Math.round(exerciseCaloriesRaw),
    });
  }

  if (totalSets === 0) {
    return {
      totalCalories: 0,
      netCalories: 0,
      restingCalories: 0,
      mechanicalWorkCalories: 0,
      interSetCalories: 0,
      epocCalories: 0,
      totalVolumeLoadKg: 0,
      totalSets: 0,
      totalReps: 0,
      epocFactor: 0,
      perExercise: [],
    };
  }

  // Bound active recovery duration by actual logged set count (~3.75 min/set ceiling)
  // so short 3-6 set sessions with default 60 min duration don't over-credit idle time.
  const activeDurationMin = Math.min(durationMin, Math.max(8, totalSets * 3.75));

  // Layer 2: Inter-set recovery oxygen uptake & basal active expenditure
  const interSetCaloriesRaw = weight * (activeDurationMin / 60.0) * 1.35;

  // Layer 3: EPOC (Excess Post-Exercise Oxygen Consumption / Afterburn)
  const epocFactor = sessionRpe >= 7.5 ? 0.12 : 0.08;

  const subtotalCalories = mechanicalWorkCaloriesRaw + interSetCaloriesRaw;
  const epocCaloriesRaw = subtotalCalories * epocFactor;
  const rawGross = subtotalCalories + epocCaloriesRaw;

  // Physiological ceiling: traditional hypertrophy/strength averages <= 6.5 METs gross
  const maxGrossCeiling = ((6.5 * 3.5 * weight) / 200.0) * activeDurationMin;
  const grossTotalCalories = Math.round(Math.min(rawGross, maxGrossCeiling));

  // Resting metabolic expenditure (1.0 MET) during active workout window
  const restingCalories = Math.round(((1.0 * 3.5 * weight) / 200.0) * activeDurationMin);
  const netCalories = Math.max(0, grossTotalCalories - restingCalories);

  return {
    totalCalories: grossTotalCalories,
    netCalories,
    restingCalories,
    mechanicalWorkCalories: Math.round(mechanicalWorkCaloriesRaw),
    interSetCalories: Math.round(interSetCaloriesRaw),
    epocCalories: Math.round(epocCaloriesRaw),
    totalVolumeLoadKg: Math.round(totalVolumeLoadKg),
    totalSets,
    totalReps,
    epocFactor,
    perExercise,
  };
}
