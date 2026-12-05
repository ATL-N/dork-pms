// app/api/farms/[farmId]/mortality-records/[recordId]/review/route.js
// Owner / manager approves or rejects a worker's dead-bird report.
import { NextResponse } from 'next/server';
import { z } from 'zod';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole, canSupervise } from '@/app/lib/farmAccess';
import { mortalityInclude, notifyUser } from '@/app/lib/mortalityVerification';
import { logAction } from '@/app/lib/logging';
import { recordChange } from '@/app/lib/recordAudit';

const bodySchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().max(500).nullable().optional(),
});

export async function POST(request, { params }) {
  const { farmId, recordId } = await params;
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

  const role = await getFarmRole(user, farmId);
  if (!canSupervise(role)) {
    return NextResponse.json({ error: 'Only the farm owner or a manager can review reports.' }, { status: 403 });
  }

  let body;
  try {
    body = bodySchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json({ error: 'Invalid review', details: error.issues }, { status: 422 });
  }
  if (body.decision === 'REJECT' && !body.note?.trim()) {
    return NextResponse.json({ error: 'Please give a reason for rejecting.' }, { status: 422 });
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const record = await tx.mortalityRecord.findUnique({
        where: { id: recordId },
        include: { flock: true },
      });
      if (!record || record.flock.farmId !== farmId) return { status: 404, error: 'Report not found' };
      if (record.status !== 'PENDING') {
        // Already reviewed (e.g. by another manager) – return current state.
        return { status: 409, error: `This report was already ${record.status.toLowerCase()}.` };
      }
      if (role === 'MANAGER' && record.recordedById === user.id) {
        return { status: 403, error: 'You cannot approve your own report.' };
      }

      if (body.decision === 'APPROVE') {
        const newQuantity = Math.max(0, record.flock.quantity - record.quantity);
        await tx.flock.update({
          where: { id: record.flockId },
          data: { quantity: newQuantity, status: newQuantity <= 0 ? 'archived' : record.flock.status },
        });
      }

      const updated = await tx.mortalityRecord.update({
        where: { id: recordId },
        data: {
          status: body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          reviewedById: user.id,
          reviewedAt: new Date(),
          reviewNote: body.note?.trim() || null,
        },
        include: mortalityInclude,
      });
      await recordChange(tx, {
        farmId, flockId: record.flockId, recordType: 'MORTALITY', recordId, action: 'UPDATE',
        userId: user.id, before: record, after: updated, recordDate: record.date,
      });
      return { status: 200, record: updated, flockName: record.flock.name };
    });

    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });

    const r = result.record;
    await logAction('INFO', `User ${user.id} ${r.status.toLowerCase()} mortality record ${recordId}.`, {
      userId: user.id,
      farmId,
      recordId,
    });
    const title = r.status === 'APPROVED' ? 'Death report approved' : 'Death report rejected';
    const text =
      r.status === 'APPROVED'
        ? `${r.quantity} dead in ${result.flockName} was approved.`
        : `${r.quantity} dead in ${result.flockName} was rejected: ${r.reviewNote}`;
    await notifyUser(r.recordedById, title, text, {
      action: 'view_mortality',
      farmId,
      recordId,
      title,
      body: text,
    });
    return NextResponse.json(r, { status: 200 });
  } catch (error) {
    console.error('Failed to review mortality record:', error);
    return NextResponse.json({ error: 'Failed to review report' }, { status: 500 });
  }
}
