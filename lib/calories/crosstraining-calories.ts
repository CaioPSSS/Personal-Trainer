/**
 * Scientific Calorie Estimation Engine for Cross-Training & Mixed-Modal Conditioning
 *
 * Implements Compendium of Physical Activities MET benchmarks adapted with session RPE
 * intensity scaling and anaerobic glycolytic EPOC factors.
 */

export interface CrossTrainingCalorieInput {
  athleteWeightKg: number;
  durationMinutes: number;
  activityType: string; // "crossfit" | "swimming" | "cycling" | "yoga" | "martial_arts" | "other"
  sessionRpe?: number | null; // 1-10
}

export interface CrossTrainingCalorieResult {
  totalCalories: number;
  netCalories: number;
  restingCalories: number;
  effectiveMet: number;
  baseMet: number;
  epocFactor: number;
  caloriesPerMinute: number;
}

export function getBaseMetForActivity(
  activityType: string,
  sessionRpe: number = 7.5
): { baseMet: number; defaultEpoc: number } {
  const type = (activityType || '').toLowerCase().trim();

  switch (type) {
    case 'crossfit': {
      // Scale baseline MET by intensity profile (no double-RPE multiplication downstream)
      if (sessionRpe >= 9.0) {
        return { baseMet: 11.0, defaultEpoc: 0.1 }; // All-out Fran / Sprint metcon
      }
      if (sessionRpe >= 7.5) {
        return { baseMet: 9.8, defaultEpoc: 0.08 }; // Cindy / AMRAP threshold
      }
      return { baseMet: 8.2, defaultEpoc: 0.06 }; // EMOM / Strength metcon
    }
    case 'swimming':
      return { baseMet: 8.0, defaultEpoc: 0.05 };
    case 'cycling':
      return { baseMet: 7.5, defaultEpoc: 0.05 };
    case 'yoga':
      return { baseMet: 3.0, defaultEpoc: 0.0 };
    case 'martial_arts':
      return { baseMet: 8.5, defaultEpoc: 0.08 };
    default:
      return { baseMet: 6.0, defaultEpoc: 0.05 };
  }
}

export function calculateCrossTrainingCalories(
  input: CrossTrainingCalorieInput
): CrossTrainingCalorieResult {
  const weight = Math.max(30, input.athleteWeightKg || 75);
  const durationMin = Math.max(1, input.durationMinutes || 45);
  const sessionRpe = Math.min(10, Math.max(1, input.sessionRpe || 7.5));
  const type = (input.activityType || '').toLowerCase().trim();

  const { baseMet, defaultEpoc } = getBaseMetForActivity(input.activityType, sessionRpe);

  // CrossFit already scales baseMet by RPE; fixed-MET activities apply gentle RPE modulation
  const rpeMultiplier =
    type === 'crossfit' ? 1.0 : Math.max(0.75, 0.85 + (sessionRpe - 5) * 0.04);
  const effectiveMet = Number((baseMet * rpeMultiplier).toFixed(2));

  // Compendium formula: kcal/min = (MET * 3.5 * weightKg) / 200
  const peakKcalPerMin = (effectiveMet * 3.5 * weight) / 200.0;

  // Classes > 25 min in CrossFit / Martial Arts include warmup, skill prep & transitions (~55% MET)
  let rawExerciseCalories: number;
  if ((type === 'crossfit' || type === 'martial_arts') && durationMin > 25) {
    const wodMinutes = 25;
    const skillWarmupMinutes = durationMin - wodMinutes;
    rawExerciseCalories =
      peakKcalPerMin * wodMinutes + peakKcalPerMin * 0.55 * skillWarmupMinutes;
  } else {
    rawExerciseCalories = peakKcalPerMin * durationMin;
  }

  const totalCalories = Math.round(rawExerciseCalories * (1 + defaultEpoc));
  const restingCalories = Math.round(((1.0 * 3.5 * weight) / 200.0) * durationMin);
  const netCalories = Math.max(0, totalCalories - restingCalories);

  return {
    totalCalories,
    netCalories,
    restingCalories,
    effectiveMet,
    baseMet,
    epocFactor: defaultEpoc,
    caloriesPerMinute: Number((totalCalories / durationMin).toFixed(1)),
  };
}
