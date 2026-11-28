import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  createSessionToken,
  getSessionCookieOptions,
  hashPassword,
  isAuthConfigured,
  isValidEmail,
  normalizeEmail,
  verifyLoginPassword,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!isAuthConfigured()) {
    return NextResponse.json(
      { error: 'Segredo de autenticação do servidor (APP_PASSWORD) não configurado.' },
      { status: 503 }
    );
  }

  try {
    const existingCount = await prisma.appUser.count();
    if (existingCount > 0) {
      return NextResponse.json(
        { error: 'A conta principal já foi configurada. Faça login com seu e-mail e senha.' },
        { status: 409 }
      );
    }

    const body = await request.json().catch(() => null);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const rawEmail = typeof body?.email === 'string' ? body.email : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    const serverPassword = typeof body?.serverPassword === 'string' ? body.serverPassword : '';

    if (!verifyLoginPassword(serverPassword)) {
      return NextResponse.json(
        { error: 'Senha atual do servidor (APP_PASSWORD) incorreta.' },
        { status: 401 }
      );
    }

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      return NextResponse.json({ error: 'Informe um e-mail válido.' }, { status: 400 });
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: 'A senha pessoal deve ter pelo menos 8 caracteres.' },
        { status: 400 }
      );
    }

    const passwordHash = await hashPassword(password);

    const owner = await prisma.$transaction(async (tx) => {
      const doubleCheck = await tx.appUser.count();
      if (doubleCheck > 0) {
        throw new Error('ALREADY_CONFIGURED');
      }

      const createdUser = await tx.appUser.create({
        data: {
          email,
          name: name || null,
          passwordHash,
          role: 'owner',
          isActive: true,
        },
      });

      const existingSingleton = await tx.athleteProfile.findUnique({
        where: { id: 'singleton' },
        select: { id: true, displayName: true },
      });

      if (existingSingleton) {
        await tx.athleteProfile.update({
          where: { id: 'singleton' },
          data: {
            userId: createdUser.id,
            ...(!existingSingleton.displayName && name ? { displayName: name } : {}),
          },
        });
      } else {
        await tx.athleteProfile.create({
          data: {
            id: 'singleton',
            userId: createdUser.id,
            displayName: name || null,
            sessionDurationMin: 60,
          },
        });
      }

      const existingRunningSingleton = await tx.runningProfile.findUnique({
        where: { id: 'singleton' },
        select: { id: true },
      });
      if (existingRunningSingleton) {
        await tx.runningProfile.update({
          where: { id: 'singleton' },
          data: { athleteProfileId: 'singleton' },
        });
      } else {
        await tx.runningProfile.create({
          data: { id: 'singleton', athleteProfileId: 'singleton' },
        });
      }

      const existingStravaSingleton = await tx.stravaIntegration.findUnique({
        where: { id: 'singleton' },
        select: { id: true },
      });
      if (existingStravaSingleton) {
        await tx.stravaIntegration.update({
          where: { id: 'singleton' },
          data: { athleteProfileId: 'singleton' },
        });
      }

      return createdUser;
    });

    const token = createSessionToken(owner.id);
    const response = NextResponse.json({
      success: true,
      user: {
        id: owner.id,
        email: owner.email,
        name: owner.name,
        role: owner.role,
      },
    });
    response.cookies.set({
      ...getSessionCookieOptions(),
      value: token,
    });

    return response;
  } catch (error) {
    if (error instanceof Error && error.message === 'ALREADY_CONFIGURED') {
      return NextResponse.json(
        { error: 'A conta principal já foi configurada.' },
        { status: 409 }
      );
    }
    console.error('[Auth Setup Owner] Erro ao configurar conta principal:', error);
    return NextResponse.json(
      { error: 'Falha ao configurar a conta principal.' },
      { status: 500 }
    );
  }
}
