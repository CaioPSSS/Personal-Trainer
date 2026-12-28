import { NextRequest, NextResponse, after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import { Prisma } from '@prisma/client';
import { syncPlannedCalendarEvents } from '@/lib/scheduling/strength-scheduler';
import { syncPlannedCrossTraining } from '@/lib/scheduling/cross-training-scheduler';
import { dayOfWeekName, todayISO } from '@/lib/dates';
import { syncDayToMetabolicTracker } from '@/lib/integrations/metabolic-tracker';
import { invalidateCalendarSyncCache, shouldSyncCalendar } from '@/lib/scheduling/calendar-cache';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId } = tenant;

  try {
    const { searchParams } = new URL(req.url);
    const forceSync = searchParams.get('forceSync') === '1';

    if (shouldSyncCalendar(athleteProfileId, forceSync)) {
      await Promise.allSettled([
        syncPlannedCalendarEvents(athleteProfileId),
        syncPlannedCrossTraining(athleteProfileId),
      ]);
    }
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    const where: Prisma.CalendarEventWhereInput = {
      athleteProfileId,
    };

    if (startDate && endDate) {
      where.date = {
        gte: startDate,
        lte: endDate,
      };
    } else if (startDate) {
      where.date = { gte: startDate };
    } else if (endDate) {
      where.date = { lte: endDate };
    }

    const wellnessWhere: Prisma.WellnessDailyWhereInput = {
      athleteProfileId,
    };

    if (startDate && endDate) {
      wellnessWhere.date = { gte: startDate, lte: endDate };
    } else if (startDate) {
      wellnessWhere.date = { gte: startDate };
    } else if (endDate) {
      wellnessWhere.date = { lte: endDate };
    }

    const [events, wellness] = await Promise.all([
      prisma.calendarEvent.findMany({
        where,
        orderBy: [
          { date: 'asc' },
          { sortOrder: 'asc' },
          { createdAt: 'asc' },
        ],
      }),
      prisma.wellnessDaily.findMany({
        where: wellnessWhere,
      }),
    ]);

    // In-memory safety deduplication for planned events on the same date with the same title and type
    const seen = new Set<string>();
    const deduplicatedEvents = events.filter((ev) => {
      if (ev.status !== 'planned') return true;
      const key = `${ev.date}::${ev.eventType}::${ev.title.trim().toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return NextResponse.json({ events: deduplicatedEvents, wellness });
  } catch (error) {
    console.error('Erro ao buscar eventos do calendário:', error);
    return NextResponse.json(
      { error: 'Falha ao buscar eventos do calendário.' },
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
    const body = await req.json();
    const {
      date,
      eventType,
      title,
      status = 'planned',
      colorCode,
      referenceId,
      referenceModel,
      sortOrder = 0,
    } = body;

    if (!date || !eventType || !title) {
      return NextResponse.json(
        { error: 'Campos date, eventType e title são obrigatórios.' },
        { status: 400 }
      );
    }

    const allowedStatuses = ['planned', 'completed', 'skipped', 'excused'] as const;
    if (!allowedStatuses.includes(status)) {
      return NextResponse.json(
        { error: 'Status inválido. Use planned, completed, skipped ou excused.' },
        { status: 400 }
      );
    }

    // Security: validate tenant ownership of referenceId when provided
    if (referenceId && referenceModel) {
      if (referenceModel === 'RunningSession') {
        const owned = await prisma.runningSession.findFirst({
          where: { id: referenceId, runningPlan: { runningProfileId: tenant.runningProfileId } },
          select: { id: true },
        });
        if (!owned) {
          return NextResponse.json({ error: 'Sessão de corrida referenciada não pertence ao usuário.' }, { status: 403 });
        }
      } else if (referenceModel === 'RunningExecution') {
        const owned = await prisma.runningExecution.findFirst({
          where: { id: referenceId, runningProfileId: tenant.runningProfileId },
          select: { id: true },
        });
        if (!owned) {
          return NextResponse.json({ error: 'Execução de corrida referenciada não pertence ao usuário.' }, { status: 403 });
        }
      } else if (referenceModel === 'CrossTrainingActivity') {
        const owned = await prisma.crossTrainingActivity.findFirst({
          where: { id: referenceId, athleteProfileId },
          select: { id: true },
        });
        if (!owned) {
          return NextResponse.json({ error: 'Atividade de cross-training referenciada não pertence ao usuário.' }, { status: 403 });
        }
      } else if (referenceModel === 'WorkoutExecution') {
        const owned = await prisma.workoutExecution.findFirst({
          where: { id: referenceId, athleteProfileId },
          select: { id: true },
        });
        if (!owned) {
          return NextResponse.json({ error: 'Execução de treino referenciada não pertence ao usuário.' }, { status: 403 });
        }
      } else if (referenceModel === 'WorkoutDayTemplate') {
        const owned = await prisma.workoutDayTemplate.findFirst({
          where: { id: referenceId, mesocyclePlan: { athleteProfileId } },
          select: { id: true },
        });
        if (!owned) {
          return NextResponse.json({ error: 'Template de treino referenciado não pertence ao usuário.' }, { status: 403 });
        }
      }
    }

    // Regra de Ouro: Proíbe criar treinos planejados em datas passadas
    if (status === 'planned' && date < todayISO()) {
      return NextResponse.json(
        { error: 'Não é permitido criar treinos planejados em datas passadas. O histórico é imutável.' },
        { status: 400 }
      );
    }

    const newEvent = await prisma.calendarEvent.create({
      data: {
        athleteProfileId,
        date,
        eventType,
        title,
        status,
        colorCode,
        referenceId,
        referenceModel,
        sortOrder,
      },
    });

    invalidateCalendarSyncCache(athleteProfileId);
    return NextResponse.json({ event: newEvent }, { status: 201 });
  } catch (error) {
    console.error('Erro ao criar evento do calendário:', error);
    return NextResponse.json(
      { error: 'Falha ao criar evento no calendário.' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const tenant = await resolveRequestTenant(req);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, runningProfileId } = tenant;

  try {
    const body = await req.json();
    const { eventId, sessionId, newDate, date } = body;

    const targetDate = newDate || date;

    if ((!eventId && !sessionId) || !targetDate) {
      return NextResponse.json(
        { error: 'Parâmetros (eventId ou sessionId) e targetDate/newDate são obrigatórios.' },
        { status: 400 }
      );
    }

    // Regra de Ouro: Imutabilidade do Passado (date >= todayISO)
    if (targetDate < todayISO()) {
      return NextResponse.json(
        { error: 'Não é permitido reagendar treinos para datas passadas. O histórico anterior a hoje é imutável.' },
        { status: 400 }
      );
    }

    let existing = eventId
      ? await prisma.calendarEvent.findFirst({
          where: { id: eventId, athleteProfileId },
        })
      : null;

    if (!existing && sessionId) {
      existing = await prisma.calendarEvent.findFirst({
        where: {
          athleteProfileId,
          referenceId: sessionId,
          referenceModel: 'RunningSession',
        },
      });

      if (!existing) {
        const runSession = await prisma.runningSession.findFirst({
          where: {
            id: sessionId,
            runningPlan: { runningProfileId },
          },
        });
        if (runSession) {
          existing = await prisma.calendarEvent.create({
            data: {
              athleteProfileId,
              date: targetDate,
              eventType: 'running',
              referenceId: runSession.id,
              referenceModel: 'RunningSession',
              title: runSession.title,
              status: runSession.status,
              colorCode: '#10b981',
              sortOrder: 1,
            },
          });
        }
      }
    }

    if (!existing) {
      return NextResponse.json(
        { error: 'Evento não encontrado.' },
        { status: 404 }
      );
    }

    const previousDate = existing.date;

    const isMovingBackToOriginal = existing.originalDate && targetDate === existing.originalDate;
    const newOriginalDate = isMovingBackToOriginal
      ? null
      : (existing.originalDate ?? existing.date);

    const updated = await prisma.calendarEvent.update({
      where: { id: existing.id },
      data: {
        date: targetDate,
        originalDate: newOriginalDate,
      },
    });

    // 1. If it's a planned or linked running session, synchronize the RunningSession model (tenant-scoped)
    if (existing.referenceModel === 'RunningSession' && existing.referenceId) {
      await prisma.runningSession.updateMany({
        where: { id: existing.referenceId, runningPlan: { runningProfileId } },
        data: {
          scheduledDate: targetDate,
          dayOfWeek: dayOfWeekName(targetDate),
        },
      });
    }

    // 2. If it's a running execution, update the execution's date as well (tenant-scoped)
    if (existing.referenceModel === 'RunningExecution' && existing.referenceId) {
      await prisma.runningExecution.updateMany({
        where: { id: existing.referenceId, runningProfileId },
        data: {
          date: targetDate,
        },
      });
    }

    // 3. If it's a cross-training activity (planned or completed), synchronize its date as well (tenant-scoped)
    if (existing.referenceModel === 'CrossTrainingActivity' && existing.referenceId) {
      await prisma.crossTrainingActivity.updateMany({
        where: { id: existing.referenceId, athleteProfileId },
        data: {
          date: targetDate,
        },
      });
    }

    // 4. If it's a strength workout execution, synchronize its date as well (tenant-scoped)
    if (existing.referenceModel === 'WorkoutExecution' && existing.referenceId) {
      await prisma.workoutExecution.updateMany({
        where: { id: existing.referenceId, athleteProfileId },
        data: {
          date: targetDate,
        },
      });
    }

    // 5. If a completed activity was moved, update daily totals in Meu Rastreador Metabólico
    if (existing.status === 'completed' && previousDate !== targetDate) {
      after(async () => {
        try {
          await syncDayToMetabolicTracker(previousDate, { clearIfEmpty: true }, athleteProfileId);
          await syncDayToMetabolicTracker(targetDate, {}, athleteProfileId);
        } catch (err) {
          console.warn('[Calendar PATCH] Falha no sync com Rastreador:', err);
        }
      });
    }

    invalidateCalendarSyncCache(existing.athleteProfileId);
    return NextResponse.json({ event: updated });
  } catch (error) {
    console.error('Erro ao atualizar evento do calendário:', error);
    return NextResponse.json(
      { error: 'Falha ao atualizar evento no calendário.' },
      { status: 500 }
    );
  }
}
