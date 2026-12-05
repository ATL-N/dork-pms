// app/api/farms/[farmId]/headcounts/route.js
// All headcounts on a farm (used by the mobile app's down-sync).
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole } from '@/app/lib/farmAccess';

export async function GET(request, { params }) {
  const { farmId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  if (!(await getFarmRole(user, farmId))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const headcounts = await prisma.headcount.findMany({
    where: { flock: { farmId } },
    include: { countedBy: { select: { id: true, name: true } } },
    orderBy: { date: 'asc' },
  });
  return NextResponse.json(headcounts);
}
