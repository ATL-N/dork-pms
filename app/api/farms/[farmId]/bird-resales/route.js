// app/api/farms/[farmId]/bird-resales/route.js
// All bird sales on a farm (used by the mobile app's down-sync, so sales
// recorded on another phone or on the web show in each flock's history).
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole } from '@/app/lib/farmAccess';

// Retired: bird sales are recorded through
// /api/farms/[farmId]/flocks/[flockId]/bird-resales or /api/finances/bird-sales,
// which check the flock and keep the edit history.
export async function POST() {
  return NextResponse.json({ error: 'This address is no longer used. Please update the app.' }, { status: 410 });
}

export async function GET(request, { params }) {
  const { farmId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  if (!(await getFarmRole(user, farmId))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const resales = await prisma.birdResale.findMany({
    where: { flock: { farmId } },
    select: {
      id: true,
      flockId: true,
      quantity: true,
      revenue: true,
      date: true,
      notes: true,
      recordedById: true,
      recordedBy: { select: { id: true, name: true } },
    },
    orderBy: { date: 'asc' },
  });
  return NextResponse.json(resales);
}
