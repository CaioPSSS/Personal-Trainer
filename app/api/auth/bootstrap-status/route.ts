import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const userCount = await prisma.appUser.count();
    return NextResponse.json({ needsOwnerSetup: userCount === 0 });
  } catch (error) {
    console.error('[Auth Bootstrap Status] Erro ao verificar status inicial:', error);
    return NextResponse.json({ needsOwnerSetup: false }, { status: 500 });
  }
}
