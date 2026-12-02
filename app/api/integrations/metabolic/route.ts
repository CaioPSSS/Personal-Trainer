import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { unauthorizedResponse } from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';
import {
  fetchDailyNutrition,
  reconcileEcosystemRange,
  getSyncConfig,
  fetchFromMetabolicTracker,
} from '@/lib/integrations/metabolic-tracker';
import { isISODate, todayISO, shiftISODate } from '@/lib/dates';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId } = tenant;

  try {
    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    if (date) {
      if (!isISODate(date)) {
        return NextResponse.json({ error: 'Parâmetro date deve estar no formato YYYY-MM-DD.' }, { status: 400 });
      }
      // 1. Tenta buscar do cache local em WellnessDaily
      const cached = await prisma.wellnessDaily.findUnique({
        where: { athleteProfileId_date: { athleteProfileId, date } },
      });

      if (cached && (cached.caloriesConsumed != null || cached.calorieTarget != null)) {
        return NextResponse.json({
          success: true,
          source: 'cache',
          nutrition: {
            date,
            caloriesConsumed: cached.caloriesConsumed,
            proteinConsumed: cached.proteinConsumed,
            currentCalorieTarget: cached.calorieTarget,
            dietGoal: cached.dietGoal,
            weight: cached.bodyWeightKg,
          },
        });
      }

      // Se não estiver em cache, tenta buscar do Rastreador
      const live = await fetchDailyNutrition(date, athleteProfileId);
      return NextResponse.json({
        success: true,
        source: live ? 'live' : 'not_found',
        nutrition: live,
      });
    }

    if (startDate && endDate) {
      if (!isISODate(startDate) || !isISODate(endDate)) {
        return NextResponse.json({ error: 'startDate e endDate devem estar no formato YYYY-MM-DD.' }, { status: 400 });
      }
      const logs = await prisma.wellnessDaily.findMany({
        where: {
          athleteProfileId,
          date: { gte: startDate, lte: endDate },
        },
        orderBy: { date: 'asc' },
      });

      return NextResponse.json({
        success: true,
        items: logs.map((l) => ({
          date: l.date,
          caloriesConsumed: l.caloriesConsumed,
          proteinConsumed: l.proteinConsumed,
          currentCalorieTarget: l.calorieTarget,
          dietGoal: l.dietGoal,
          weight: l.bodyWeightKg,
        })),
      });
    }

    return NextResponse.json({ error: 'Informe date ou startDate e endDate' }, { status: 400 });
  } catch (error) {
    console.error('[Metabolic Integration] Erro no GET:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant) {
    return unauthorizedResponse();
  }
  const { athleteProfileId, userEmail } = tenant;

  try {
    const body = await request.json().catch(() => ({}));
    const action = body.action || 'reconcile';

    if (action === 'test_connection') {
      const { url, userEmail: resolvedEmail } = await getSyncConfig({ athleteProfileId, userEmail });
      const testPath = resolvedEmail
        ? `/api/integrations/trainer/test?userEmail=${encodeURIComponent(resolvedEmail)}`
        : '/api/integrations/trainer/test';

      try {
        const { response: res } = await fetchFromMetabolicTracker(
          testPath,
          { method: 'GET' },
          3000,
          { athleteProfileId, userEmail: resolvedEmail }
        );

        if (res.ok) {
          const payload = await res.json().catch(() => ({}));
          return NextResponse.json({
            success: true,
            status: 'connected',
            schemaVersion: payload.schemaVersion ?? 2,
            syncMode: payload.syncMode ?? 'replace_daily_total',
            userEmail: resolvedEmail,
            url,
          });
        }
        if (res.status === 404) {
          const errPayload = await res.json().catch(() => ({}));
          if (errPayload?.error === 'USER_NOT_FOUND') {
            return NextResponse.json({
              success: false,
              status: 'user_not_found',
              statusCode: 404,
              message: errPayload.message || 'Usuário não cadastrado no Rastreador Metabólico.',
              userEmail: resolvedEmail,
              url,
            });
          }
        }
        return NextResponse.json({
          success: false,
          status: res.status === 401 ? 'unauthorized' : 'error',
          statusCode: res.status,
          userEmail: resolvedEmail,
          url,
        });
      } catch (connErr) {
        console.warn('[Metabolic Integration] Falha no test_connection:', connErr);
        return NextResponse.json({
          success: false,
          status: 'offline',
          url,
        });
      }
    }

    // Default: reconcile range (últimos 14 dias se não especificado)
    const defaultEnd = todayISO();
    const defaultStart = shiftISODate(defaultEnd, -14);

    const startDate = body.startDate ?? defaultStart;
    const endDate = body.endDate ?? defaultEnd;

    if (!isISODate(startDate) || !isISODate(endDate)) {
      return NextResponse.json(
        { error: 'startDate e endDate devem estar no formato YYYY-MM-DD.' },
        { status: 400 }
      );
    }

    const result = await reconcileEcosystemRange(startDate, endDate, athleteProfileId);

    return NextResponse.json({
      success: true,
      action: 'reconcile',
      period: { startDate, endDate },
      result,
    });
  } catch (error) {
    console.error('[Metabolic Integration] Erro no POST:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
