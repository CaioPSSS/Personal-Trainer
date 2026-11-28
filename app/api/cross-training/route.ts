import { NextRequest, NextResponse, after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { Prisma } from '@prisma/client';
import { calculateCrossTrainingCalories, resolveAthleteWeightKg } from '@/lib/calories';
import { syncDayToMetabolicTracker } from '@/lib/integrations/metabolic-tracker';
import { rebalanceWeekSchedule } from '@/lib/scheduling/strength-scheduler';
import { todayISO, shiftISODate } from '@/lib/dates';

export const dynamic = 'force-dynamic';

export const ACTIVITY_LABELS: Record<string, string> = {
  crossfit: 'CrossFit 🔥',
  swimming: 'Natação 🏊',
  cycling: 'Ciclismo 🚴',
  yoga: 'Yoga 🧘',
  martial_arts: 'Artes Marciais 🥊',
  other: 'Cross-Training 🟣',
};

interface CrossTrainingPayload {
  activityType: 'crossfit' | 'swimming' | 'cycling' | 'yoga' | 'martial_arts' | 'other' | string;
  date?: string; // YYYY-MM-DD
  title?: string;
  durationMinutes: number;
  sessionRpe?: number;
  muscleGroups?: string[];
  notes?: string;
}

export async function GET(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }

  try {
    const dateLimit = shiftISODate(todayISO(), -60);

    const activities = await prisma.crossTrainingActivity.findMany({
      where: {
        athleteProfileId: tenant.athleteProfileId,
        date: { gte: dateLimit },
      },
      orderBy: { date: 'desc' },
    });

    return NextResponse.json({ activities });
  } catch (error) {
    console.error('[Cross-Training] Erro ao buscar atividades:', error);
    return NextResponse.json(
      { error: 'Falha ao buscar atividades de cross-training.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId } = tenant;

  try {
    const body: CrossTrainingPayload = await req.json();
    const {
      activityType,
      date = todayISO(),
      title,
      durationMinutes,
      sessionRpe,
      muscleGroups = [],
      notes,
    } = body;

    if (!activityType) {
      return NextResponse.json(
        { error: 'Tipo de atividade (activityType) é obrigatório.' },
        { status: 400 }
      );
    }

    if (!durationMinutes || durationMinutes <= 0) {
      return NextResponse.json(
        { error: 'Duração em minutos inválida.' },
        { status: 400 }
      );
    }

    const activityLabel = ACTIVITY_LABELS[activityType] || 'Cross-Training';
    const finalTitle = title?.trim() || activityLabel;

    // Resolve athlete weight and compute cross-training calories
    const athleteWeightKg = await resolveAthleteWeightKg(athleteProfileId, date);
    const crossCal = calculateCrossTrainingCalories({
      athleteWeightKg,
      durationMinutes: parseInt(String(durationMinutes), 10),
      activityType,
      sessionRpe: sessionRpe ? parseFloat(String(sessionRpe)) : 7.5,
    });
    const caloriesBurned = crossCal.totalCalories;

    const result = await prisma.$transaction(async (tx) => {
      // Absorb an existing planned recurring CrossTrainingActivity of the same type/date if present
      const plannedMatch = await tx.crossTrainingActivity.findFirst({
        where: {
          athleteProfileId,
          date,
          activityType,
          status: 'planned',
        },
        orderBy: { createdAt: 'asc' },
      });

      const activity = plannedMatch
        ? await tx.crossTrainingActivity.update({
            where: { id: plannedMatch.id },
            data: {
              title: title?.trim() || plannedMatch.title || activityLabel,
              durationMinutes: parseInt(String(durationMinutes), 10),
              sessionRpe: sessionRpe ? parseFloat(String(sessionRpe)) : null,
              caloriesBurned,
              muscleGroups: muscleGroups as unknown as Prisma.InputJsonValue,
              notes: notes?.trim() || null,
              status: 'completed',
            },
          })
        : await tx.crossTrainingActivity.create({
            data: {
              athleteProfileId,
              date,
              activityType,
              title: finalTitle,
              durationMinutes: parseInt(String(durationMinutes), 10),
              sessionRpe: sessionRpe ? parseFloat(String(sessionRpe)) : null,
              caloriesBurned,
              muscleGroups: muscleGroups as unknown as Prisma.InputJsonValue,
              notes: notes?.trim() || null,
              status: 'completed',
            },
          });

      const existingCalendarEvent = plannedMatch
        ? await tx.calendarEvent.findFirst({
            where: {
              athleteProfileId,
              referenceModel: 'CrossTrainingActivity',
              referenceId: plannedMatch.id,
            },
          })
        : null;

      const calendarEvent = existingCalendarEvent
        ? await tx.calendarEvent.update({
            where: { id: existingCalendarEvent.id },
            data: {
              status: 'completed',
              title: activity.title || finalTitle,
              caloriesBurned,
            },
          })
        : await tx.calendarEvent.create({
            data: {
              athleteProfileId,
              date,
              eventType: activityType,
              status: 'completed',
              referenceModel: 'CrossTrainingActivity',
              referenceId: activity.id,
              title: activity.title || finalTitle,
              caloriesBurned,
              sortOrder: 1,
            },
          });

      return { activity, calendarEvent };
    });

    // Dynamically rebalance target week strength workouts around newly logged cross-training
    let rebalanceSummary = null;
    try {
      rebalanceSummary = await rebalanceWeekSchedule(athleteProfileId, date);
    } catch (rebalanceErr) {
      console.warn('[Cross-Training POST] Falha ao rebalancear agenda da semana:', rebalanceErr);
    }

    // Sincroniza o dia consolidado com o Meu Rastreador Metabólico via after()
    after(async () => {
      try {
        await syncDayToMetabolicTracker(date, {}, athleteProfileId);
      } catch (err) {
        console.warn('[MetabolicSync] Falha no sync Cross-Training com Rastreador:', err);
      }
    });

    return NextResponse.json(
      {
        success: true,
        activity: result.activity,
        calendarEvent: result.calendarEvent,
        rebalance: rebalanceSummary,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('[Cross-Training] Erro ao registrar atividade:', error);
    return NextResponse.json(
      { error: 'Falha ao registrar atividade de cross-training.' },
      { status: 500 }
    );
  }
}
