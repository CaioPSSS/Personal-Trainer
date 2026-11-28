import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  hashPassword,
  isValidEmail,
  normalizeEmail,
  unauthorizedResponse,
  verifyPasswordHash,
} from '@/lib/auth';
import { resolveRequestTenant } from '@/lib/user-context';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant || !tenant.userId) {
    return unauthorizedResponse();
  }

  const currentUser = await prisma.appUser.findUnique({
    where: { id: tenant.userId },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      createdAt: true,
    },
  });

  if (!currentUser) {
    return unauthorizedResponse();
  }

  const users =
    currentUser.role === 'owner'
      ? await prisma.appUser.findMany({
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            isActive: true,
            createdAt: true,
            athleteProfile: {
              select: { id: true, displayName: true },
            },
          },
        })
      : [];

  return NextResponse.json({ currentUser, users });
}

export async function POST(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant || !tenant.userId) {
    return unauthorizedResponse();
  }

  if (tenant.userRole !== 'owner') {
    return NextResponse.json(
      { error: 'Apenas o administrador principal pode criar novos usuários.' },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => null);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const rawEmail = typeof body?.email === 'string' ? body.email : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    const email = normalizeEmail(rawEmail);
    if (!isValidEmail(email)) {
      return NextResponse.json({ error: 'Informe um e-mail válido.' }, { status: 400 });
    }

    if (password.length < 8) {
      return NextResponse.json(
        { error: 'A senha inicial do novo usuário deve ter pelo menos 8 caracteres.' },
        { status: 400 }
      );
    }

    const existing = await prisma.appUser.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      return NextResponse.json(
        { error: 'Já existe um usuário cadastrado com este e-mail.' },
        { status: 409 }
      );
    }

    const passwordHash = await hashPassword(password);

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.appUser.create({
        data: {
          email,
          name: name || null,
          passwordHash,
          role: 'member',
          isActive: true,
        },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          isActive: true,
          createdAt: true,
        },
      });

      const athleteProfile = await tx.athleteProfile.create({
        data: {
          userId: user.id,
          displayName: name || null,
          sessionDurationMin: 60,
        },
        select: { id: true, displayName: true },
      });

      await tx.runningProfile.create({
        data: {
          athleteProfileId: athleteProfile.id,
        },
      });

      return { ...user, athleteProfile };
    });

    return NextResponse.json({ success: true, user: created }, { status: 201 });
  } catch (error) {
    console.error('[API /api/users POST] Erro ao criar usuário:', error);
    return NextResponse.json({ error: 'Falha ao criar novo usuário.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const tenant = await resolveRequestTenant(request);
  if (!tenant || !tenant.userId) {
    return unauthorizedResponse();
  }

  try {
    const body = await request.json().catch(() => null);
    const action = typeof body?.action === 'string' ? body.action : 'update_self';

    if (action === 'admin_update') {
      if (tenant.userRole !== 'owner') {
        return NextResponse.json(
          { error: 'Apenas o administrador principal pode gerenciar outros usuários.' },
          { status: 403 }
        );
      }

      const targetUserId = typeof body?.userId === 'string' ? body.userId.trim() : '';
      if (!targetUserId) {
        return NextResponse.json({ error: 'userId é obrigatório.' }, { status: 400 });
      }

      const targetUser = await prisma.appUser.findUnique({
        where: { id: targetUserId },
        select: { id: true, role: true },
      });
      if (!targetUser) {
        return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
      }

      const updates: { isActive?: boolean; passwordHash?: string; name?: string | null } = {};
      if (typeof body?.isActive === 'boolean') {
        if (targetUser.id === tenant.userId && body.isActive === false) {
          return NextResponse.json(
            { error: 'Você não pode desativar sua própria conta.' },
            { status: 400 }
          );
        }
        updates.isActive = body.isActive;
      }

      if (typeof body?.newPassword === 'string' && body.newPassword.length > 0) {
        if (body.newPassword.length < 8) {
          return NextResponse.json(
            { error: 'A nova senha deve ter pelo menos 8 caracteres.' },
            { status: 400 }
          );
        }
        updates.passwordHash = await hashPassword(body.newPassword);
      }

      if (typeof body?.name === 'string') {
        updates.name = body.name.trim() || null;
      }

      const updated = await prisma.appUser.update({
        where: { id: targetUserId },
        data: updates,
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          isActive: true,
          createdAt: true,
        },
      });

      return NextResponse.json({ success: true, user: updated });
    }

    // Self-service update (name, email, or password)
    const selfUser = await prisma.appUser.findUnique({
      where: { id: tenant.userId },
      select: { id: true, email: true, passwordHash: true },
    });
    if (!selfUser) {
      return unauthorizedResponse();
    }

    const selfUpdates: { name?: string | null; email?: string; passwordHash?: string } = {};

    if (typeof body?.name === 'string') {
      selfUpdates.name = body.name.trim() || null;
    }

    if (typeof body?.email === 'string' && body.email.trim()) {
      const nextEmail = normalizeEmail(body.email);
      if (!isValidEmail(nextEmail)) {
        return NextResponse.json({ error: 'Informe um e-mail válido.' }, { status: 400 });
      }
      if (nextEmail !== selfUser.email) {
        const conflict = await prisma.appUser.findUnique({
          where: { email: nextEmail },
          select: { id: true },
        });
        if (conflict) {
          return NextResponse.json(
            { error: 'Este e-mail já está em uso por outra conta.' },
            { status: 409 }
          );
        }
        selfUpdates.email = nextEmail;
      }
    }

    if (typeof body?.newPassword === 'string' && body.newPassword.length > 0) {
      const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      if (!currentPassword || !(await verifyPasswordHash(currentPassword, selfUser.passwordHash))) {
        return NextResponse.json({ error: 'Senha atual incorreta.' }, { status: 401 });
      }
      if (body.newPassword.length < 8) {
        return NextResponse.json(
          { error: 'A nova senha deve ter pelo menos 8 caracteres.' },
          { status: 400 }
        );
      }
      selfUpdates.passwordHash = await hashPassword(body.newPassword);
    }

    const updatedSelf = await prisma.appUser.update({
      where: { id: tenant.userId },
      data: selfUpdates,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
      },
    });

    return NextResponse.json({ success: true, user: updatedSelf });
  } catch (error) {
    console.error('[API /api/users PATCH] Erro ao atualizar usuário:', error);
    return NextResponse.json({ error: 'Falha ao atualizar usuário.' }, { status: 500 });
  }
}
