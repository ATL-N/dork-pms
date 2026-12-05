// app/api/farms/[farmId]/record-changes/route.js
// Edit history for the farm's egg, feed, death and bird-sale records.
// Owners and managers only.
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole, canSupervise } from '@/app/lib/farmAccess';

export async function GET(request, { params }) {
  const { farmId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const role = await getFarmRole(user, farmId);
  if (!canSupervise(role)) {
    return NextResponse.json({ error: 'Only the farm owner and managers can see the edit history.' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const days = Math.min(Math.max(parseInt(searchParams.get('days') || '60', 10) || 60, 1), 180);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const changes = await prisma.recordChange.findMany({
    where: { farmId, createdAt: { gte: since } },
    include: { changedBy: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  });
  return NextResponse.json(changes, { status: 200 });
}
