// app/api/farms/[farmId]/flocks/[flockId]/headcounts/route.js
// In-person bird counts, done by the owner or a supervisor (MANAGER) only.
import { NextResponse } from 'next/server';
import { z } from 'zod';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole, canSupervise } from '@/app/lib/farmAccess';
import { logAction } from '@/app/lib/logging';

const bodySchema = z.object({
  id: z.string().min(1).optional(),
  countedBirds: z.number().int().min(0),
  applyCorrection: z.boolean().optional().default(false),
  notes: z.string().max(500).nullable().optional(),
  date: z.string().optional(),
});

export async function GET(request, { params }) {
  const { farmId, flockId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  if (!(await getFarmRole(user, farmId))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const headcounts = await prisma.headcount.findMany({
    where: { flockId, flock: { farmId } },
    include: { countedBy: { select: { id: true, name: true } } },
    orderBy: { date: 'desc' },
  });
  return NextResponse.json(headcounts);
}

export async function POST(request, { params }) {
  const { farmId, flockId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const role = await getFarmRole(user, farmId);
  if (!canSupervise(role)) {
    return NextResponse.json(
      { error: 'Only the farm owner or a supervisor can record a headcount.' },
      { status: 403 },
    );
  }

  let body;
  try {
    body = bodySchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json({ error: 'Invalid headcount', details: error.issues }, { status: 422 });
  }

  try {
    if (body.id) {
      const existing = await prisma.headcount.findUnique({ where: { id: body.id } });
      if (existing) return NextResponse.json(existing, { status: 200 });
    }

    const headcount = await prisma.$transaction(async (tx) => {
      const flock = await tx.flock.findUnique({ where: { id: flockId } });
      if (!flock || flock.farmId !== farmId) throw Object.assign(new Error('not found'), { http: 404 });

      const created = await tx.headcount.create({
        data: {
          ...(body.id ? { id: body.id } : {}),
          flockId,
          countedById: user.id,
          date: body.date ? new Date(body.date) : new Date(),
          countedBirds: body.countedBirds,
          expectedBirds: flock.quantity,
          difference: body.countedBirds - flock.quantity,
          applied: body.applyCorrection,
          notes: body.notes ?? null,
        },
        include: { countedBy: { select: { id: true, name: true } } },
      });

      if (body.applyCorrection && body.countedBirds !== flock.quantity) {
        await tx.flock.update({
          where: { id: flockId },
          data: {
            quantity: body.countedBirds,
            status: body.countedBirds <= 0 ? 'archived' : flock.status,
          },
        });
      }
      return created;
    });

    await logAction(
      'INFO',
      `User ${user.id} counted ${headcount.countedBirds} birds in flock ${flockId} (expected ${headcount.expectedBirds}, applied=${headcount.applied}).`,
      { userId: user.id, farmId, flockId, headcountId: headcount.id },
    );
    return NextResponse.json(headcount, { status: 201 });
  } catch (error) {
    if (error.http === 404) return NextResponse.json({ error: 'Flock not found' }, { status: 404 });
    if (error?.code === 'P2002') return NextResponse.json({ error: 'Already recorded' }, { status: 409 });
    console.error('Failed to record headcount:', error);
    return NextResponse.json({ error: 'Failed to record headcount' }, { status: 500 });
  }
}
