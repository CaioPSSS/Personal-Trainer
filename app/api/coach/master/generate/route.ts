import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { isISODate, todayISO, shiftISODate } from '@/lib/dates';

export const maxDuration = 300;

import {
  DataAnalystReport,
  dataAnalystReportSchema,
  DATA_ANALYST_REPORT_SCHEMA_VERSION,
  masterPlanOutputSchema,
  MASTER_PLAN_SCHEMA_VERSION,
  MasterPlanOutput,
  validateMasterPlanSemantics,
} from '@/lib/ai/contracts';
import {
  DATA_ANALYST_DEFAULT_CASCADE,
  MASTER_COACH_DEFAULT_CASCADE,
  resolveModelCascade,
} from '@/lib/ai/models';
import { generateStructuredOutput } from '@/lib/ai/openrouter';
import { buildDataAnalystPrompts, buildMasterCoachPrompts } from '@/lib/ai/prompts';
import {
  buildCompactAthleteProfile,
  buildCompactCrossTrainingDigest,
  buildCompactMesocycleSummary,
  buildConcurrentRunningDigest,
  buildWellnessNutritionDigest,
  buildWorkoutHistoryDigest,
} from '@/lib/ai/context-builders';
import { buildExerciseSubstitutionSummary } from '@/lib/ai/exercise-swap';
import { fetchHybridCoachingContext } from '@/lib/ai/hybrid-context';
import { saveMasterPlanToDb } from '@/lib/db/hypertrophyMappers';
import {
  parseAvailableDayIndices,
  scheduleMesocycleWorkouts,
} from '@/lib/scheduling/strength-scheduler';
import {
  computeCycleEndDate,
  resolveCycleAnchorMonday,
} from '@/lib/scheduling/plan-dates';
import { Prisma } from '@prisma/client';

export async function POST(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  const masterCascade = resolveModelCascade(
    process.env.MASTER_COACH_CASCADE,
    MASTER_COACH_DEFAULT_CASCADE
  );
  const analystCascade = resolveModelCascade(
    process.env.DATA_ANALYST_CASCADE,
    DATA_ANALYST_DEFAULT_CASCADE
  );

  const requestStartMs = Date.now();

  let requestedStartDate: string | null = null;
  try {
    const body = (await request.json()) as { startDate?: string };
    if (typeof body?.startDate === 'string' && isISODate(body.startDate)) {
      requestedStartDate = body.startDate;
    }
  } catch {
    // Empty or no body passed
  }

  try {
    const today = todayISO();
    const thirtyDaysAgoStr = shiftISODate(today, -30);
    const fourteenDaysAgoStr = shiftISODate(today, -14);

    const [
      athleteProfile,
      recentWorkouts,
      recentWellness,
      recentBrains,
      activeMesocycle,
      recentCrossTraining,
      swapSuggestions,
      hybridContext,
      runningProfile,
      activeRunningPlan,
      recentRunningExecutions,
    ] = await Promise.all([
      prisma.athleteProfile.findUnique({ where: { id: athleteProfileId } }),
      prisma.workoutExecution.findMany({
        where: { athleteProfileId },
        orderBy: { date: 'desc' },
        take: 56,
        include: {
          exerciseExecutions: {
            include: {
              setExecutions: true,
            },
          },
        },
      }),
      prisma.wellnessDaily.findMany({
        where: { athleteProfileId },
        orderBy: { date: 'desc' },
        take: 28,
      }),
      prisma.coachBrainEntry.findMany({
        where: {
          mesocyclePlan: { athleteProfileId },
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: {
          version: true,
          hypotheses: true,
          retrospective: true,
          createdAt: true,
        },
      }),
      prisma.mesocyclePlan.findFirst({
        where: {
          athleteProfileId,
          status: 'active',
        },
        include: {
          workoutDays: {
            orderBy: { dayOrder: 'asc' },
            include: {
              prescriptions: {
                orderBy: { sortOrder: 'asc' },
              },
            },
          },
        },
      }),
      prisma.crossTrainingActivity.findMany({
        where: {
          athleteProfileId,
          date: { gte: thirtyDaysAgoStr },
        },
        orderBy: { date: 'desc' },
      }),
      prisma.exerciseSwapSuggestion.findMany({
        where: { athleteProfileId },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
      fetchHybridCoachingContext(athleteProfileId, today),
      prisma.runningProfile.findUnique({
        where: { id: runningProfileId },
        select: {
          primaryObjective: true,
          weeklyRunsTarget: true,
          availableDays: true,
          currentPace5kSec: true,
        },
      }),
      prisma.runningPlan.findFirst({
        where: {
          runningProfileId,
          status: 'active',
        },
        orderBy: { createdAt: 'desc' },
        select: {
          title: true,
          phase: true,
          weeklyTargetKm: true,
          sessions: {
            orderBy: [{ weekNumber: 'asc' }, { scheduledDate: 'asc' }],
            select: {
              weekNumber: true,
              dayOfWeek: true,
              sessionType: true,
              title: true,
              totalDistanceKm: true,
            },
          },
        },
      }),
      prisma.runningExecution.findMany({
        where: {
          runningProfileId,
          date: { gte: fourteenDaysAgoStr },
        },
        orderBy: { date: 'desc' },
        select: {
          date: true,
          distanceKm: true,
          sessionRpe: true,
          caloriesBurned: true,
        },
      }),
    ]);

    const brainDecayWeights = [1.0, 0.7, 0.4];
    const previousCoachBrains = recentBrains.map((entry, idx) => ({
      version: entry.version,
      decayWeight: brainDecayWeights[idx] ?? 0.2,
      hypotheses: entry.hypotheses,
      retrospective: entry.retrospective,
      createdAt: entry.createdAt.toISOString(),
    }));
    const previousBrain = recentBrains[0] ?? null;
    const isBaselinePhase = recentWorkouts.length < 3;

    const exerciseSubstitutionSummary = buildExerciseSubstitutionSummary({
      swapSuggestions,
      activeMesocycle,
      recentWorkouts,
    });

    const compactProfile = buildCompactAthleteProfile(
      athleteProfile as unknown as Record<string, unknown> | null
    );
    const compactMesocycle = buildCompactMesocycleSummary(activeMesocycle);
    const workoutHistoryDigest = buildWorkoutHistoryDigest(recentWorkouts);
    const wellnessNutritionDigest = buildWellnessNutritionDigest(
      recentWellness,
      athleteProfile?.bodyWeightKg
    );
    const concurrentRunningDigest = buildConcurrentRunningDigest({
      runningProfile,
      activeRunningPlan,
      recentRuns: recentRunningExecutions,
    });
    const compactCrossTraining = buildCompactCrossTrainingDigest(recentCrossTraining);

    let analystData: DataAnalystReport;
    let analystRunLogId: string = 'bypass';
    let analystModelUsed = 'bypass';
    let analystAttempts = 0;

    if (isBaselinePhase) {
      const permanentNotes = exerciseSubstitutionSummary.permanentSwaps.map(
        (s) => `Respeitar substituição permanente: usar "${s.replacementExercise}" em vez de "${s.originalExercise}"`
      );
      const gapNotes = hybridContext.trainingGapDigest
        ? [
            `Pausa recente registrada (${hybridContext.trainingGapDigest.reasonsLabelPTBR ?? 'Pausa'}, ${hybridContext.trainingGapDigest.durationDays} dias). Preservar prescricoes normais nos templates permanentes — a Rampa Deterministica ajustara carga/series/RPE automaticamente nas Fases 1 e 2.`,
          ]
        : [];
      analystData = {
        executiveSummary: hybridContext.trainingGapDigest
          ? `Baseline/Retorno pos-pausa (${hybridContext.trainingGapDigest.reasonsLabelPTBR ?? 'Pausa'}, ${hybridContext.trainingGapDigest.durationDays} dias). Projetar bloco de hipertrofia com alto SFR e volume estacionario normal (a Rampa de Retorno deterministica cuidara das reducoes temporarias).`
          : 'Baseline phase. Sem histórico suficiente para análise estatística; projetar bloco inicial de hipertrofia com alto SFR baseado no perfil do atleta, corrida concorrente e recuperação.',
        exercisePerformance: [],
        progressionSignals: {
          progressionCompliance: 'moderate',
          keyBottlenecks: hybridContext.trainingGapDigest
            ? [`Interrupção externa (${hybridContext.trainingGapDigest.reasonsLabelPTBR ?? 'Pausa'}) — não penalizar aderência.`]
            : ['N/A - Fase inicial (Baseline)'],
          recoveryConstraints: ['N/A - Fase inicial (Baseline)'],
        },
        recommendationsForMaster: [
          'Estabelecer dupla progressão limpa com RIR bem calibrado',
          'Priorizar exercícios de alto SFR e estabilidade mecânica',
          'Calibrar volume conforme perfil, sono, dieta e carga concorrente de corrida/CrossFit',
          ...permanentNotes,
          ...gapNotes,
        ],
      };
    } else {
      const analystPrompts = buildDataAnalystPrompts({
        athleteProfile: compactProfile,
        activeMesocycle: compactMesocycle,
        recentWorkouts: [],
        recentWellness: [],
        workoutHistoryDigest,
        wellnessNutritionDigest,
        concurrentRunningDigest,
        runningSummary: hybridContext.runningSummary,
        crossTrainingSummary:
          compactCrossTraining.length > 0 ? compactCrossTraining : hybridContext.crossTrainingSummary,
        readinessSummary: hybridContext.readinessSummary,
        trainingGapDigest: hybridContext.trainingGapDigest,
        exerciseSubstitutionSummary,
      });

      const analystResult = await generateStructuredOutput<DataAnalystReport>({
        schemaId: `data-analyst-report-${DATA_ANALYST_REPORT_SCHEMA_VERSION}`,
        schema: dataAnalystReportSchema,
        systemPrompt: analystPrompts.systemPrompt,
        userPrompt: analystPrompts.userPrompt,
        modelCascade: analystCascade,
        maxRetries: 1,
        temperature: 0.15,
        reasoningEffort: 'low',
        maxTokens: 12000,
        perModelTimeoutsMs: [40_000, 25_000],
        totalBudgetMs: 65_000,
      });

      const analystRunLog = await prisma.aiRunLog.create({
        data: {
          athleteProfileId,
          runType: 'data_analyst_cycle_review',
          mode: 'cycle_analysis',
          status: 'success',
          primaryModel: analystResult.modelUsed,
          fallbackModel: analystCascade.find((m) => m !== analystResult.modelUsed) ?? null,
          attemptCount: analystResult.attempts,
          latencyMs: analystResult.latencyMs,
          requestPayload: {
            schemaVersion: DATA_ANALYST_REPORT_SCHEMA_VERSION,
            cascadeConfig: analystCascade,
            usage: analystResult.usage,
            contextSizes: {
              workouts: recentWorkouts.length,
              exercisesDigested: workoutHistoryDigest.exercises.length,
              wellnessDays: wellnessNutritionDigest.daysLogged,
              hasConcurrentRunning: Boolean(concurrentRunningDigest),
              permanentSwaps: exerciseSubstitutionSummary.permanentSwaps.length,
              frequentSwaps: exerciseSubstitutionSummary.frequentSwaps.length,
            },
          } as unknown as Prisma.InputJsonValue,
          responsePayload: analystResult.data as unknown as Prisma.InputJsonValue,
        },
      });

      analystData = analystResult.data;
      analystRunLogId = String(analystRunLog.id);
      analystModelUsed = analystResult.modelUsed;
      analystAttempts = analystResult.attempts;
    }

    const masterPrompts = buildMasterCoachPrompts({
      athleteProfile: compactProfile,
      analystReport: analystData,
      previousCoachBrain: previousBrain,
      previousCoachBrains,
      recentWorkouts: [],
      recentWellness: [],
      workoutHistoryDigest,
      wellnessNutritionDigest,
      concurrentRunningDigest,
      crossTrainingSummary:
        compactCrossTraining.length > 0 ? compactCrossTraining : hybridContext.crossTrainingSummary,
      runningSummary: hybridContext.runningSummary,
      readinessSummary: hybridContext.readinessSummary,
      trainingGapDigest: hybridContext.trainingGapDigest,
      isBaselinePhase,
      exerciseSubstitutionSummary,
    });

    // Reserve generous time for the flagship model (~180s) while keeping fallback headroom inside Vercel's 300s cap
    const elapsedBeforeMasterMs = Date.now() - requestStartMs;
    const masterBudgetMs = Math.max(90_000, 275_000 - elapsedBeforeMasterMs);
    const expectedDaysCount =
      athleteProfile?.weeklyWorkoutsTarget &&
      athleteProfile.weeklyWorkoutsTarget >= 2 &&
      athleteProfile.weeklyWorkoutsTarget <= 6
        ? athleteProfile.weeklyWorkoutsTarget
        : null;

    const result = await generateStructuredOutput<MasterPlanOutput>({
      schemaId: `master-plan-${MASTER_PLAN_SCHEMA_VERSION}`,
      schema: masterPlanOutputSchema,
      systemPrompt: masterPrompts.systemPrompt,
      userPrompt: masterPrompts.userPrompt,
      modelCascade: masterCascade,
      maxRetries: 1,
      temperature: 0.15,
      reasoningEffort: 'medium',
      maxTokens: 24000,
      perModelTimeoutsMs: [180_000, 65_000, 30_000],
      totalBudgetMs: masterBudgetMs,
      semanticValidator: (plan) => validateMasterPlanSemantics(plan, expectedDaysCount),
    });

    const runLog = await prisma.aiRunLog.create({
      data: {
        athleteProfileId,
        runType: 'master_coach_generation',
        mode: 'mesocycle_generation',
        status: 'success',
        primaryModel: result.modelUsed,
        fallbackModel: masterCascade.find((m) => m !== result.modelUsed) ?? null,
        attemptCount: result.attempts,
        latencyMs: result.latencyMs,
        requestPayload: {
          schemaVersion: MASTER_PLAN_SCHEMA_VERSION,
          cascadeConfig: masterCascade,
          usage: result.usage,
          analystRunLogId: analystRunLogId,
          analystSummary: analystData.executiveSummary,
          contextSizes: {
            workouts: recentWorkouts.length,
            wellnessDays: wellnessNutritionDigest.daysLogged,
            hasConcurrentRunning: Boolean(concurrentRunningDigest),
            permanentSwaps: exerciseSubstitutionSummary.permanentSwaps.length,
            frequentSwaps: exerciseSubstitutionSummary.frequentSwaps.length,
          },
        } as unknown as Prisma.InputJsonValue,
        responsePayload: result.data as unknown as Prisma.InputJsonValue,
      },
    });

    const availableDayIndices = parseAvailableDayIndices(athleteProfile?.availableDays);
    const weeklyTarget =
      athleteProfile?.weeklyWorkoutsTarget ?? Math.max(1, result.data.mesocycle.days.length);
    const anchor = resolveCycleAnchorMonday({
      today,
      availableDayIndices,
      weeklyTarget,
      requestedStartDate,
    });
    const endDate = computeCycleEndDate(anchor.anchorMonday, result.data.mesocycle.durationWeeks);

    const createdPlan = await saveMasterPlanToDb(
      athleteProfileId,
      result.data,
      runLog.id,
      {
        movementRestrictions: athleteProfile?.movementRestrictions,
        injuryHistory: hybridContext.runningProfile?.injuryHistory,
        availableEquipment: athleteProfile?.availableEquipment,
      },
      {
        startDate: anchor.effectiveStartDate,
        endDate,
      }
    );

    // Deterministically schedule workouts across the active mesocycle into CalendarEvent
    await scheduleMesocycleWorkouts(athleteProfileId, anchor.effectiveStartDate);

    return NextResponse.json({
      success: true,
      mesocyclePlanId: String(createdPlan.id),
      startDate: anchor.effectiveStartDate,
      endDate,
      anchorMonday: anchor.anchorMonday,
      rolledToNextWeek: anchor.rolledToNextWeek,
      modelUsed: result.modelUsed,
      analystModelUsed: analystModelUsed,
      attempts: result.attempts,
      analystAttempts: analystAttempts,
    });
  } catch (error) {
    console.error('[Master Coach] Error during generation:', error);
    const message = error instanceof Error ? error.message : String(error);

    try {
      await prisma.aiRunLog.create({
        data: {
          athleteProfileId,
          runType: 'master_coach_generation',
          mode: 'mesocycle_generation',
          status: 'failed',
          primaryModel: masterCascade[0] ?? 'unknown',
          fallbackModel: masterCascade[1] ?? null,
          errorMessage: message,
        },
      });
    } catch (logErr) {
      console.error('[Master Coach] Failed to persist AiRunLog:', logErr);
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Failed to generate mesocycle plan.',
      },
      { status: 500 },
    );
  }
}
