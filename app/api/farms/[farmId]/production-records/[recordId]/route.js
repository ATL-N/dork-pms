// app/api/farms/[farmId]/production-records/[recordId]/route.js
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { editLockReason, recordChange } from '@/app/lib/recordAudit';

async function loadForChange(recordId, user, farmId) {
    const record = await prisma.eggProductionRecord.findUnique({
        where: { id: recordId },
        include: { flock: { select: { farmId: true } } },
    });
    if (!record) return { status: 404, error: 'Record not found' };
    if (record.flock.farmId !== farmId) return { status: 404, error: 'Record does not belong to this farm' };

    const role = await getFarmRole(user, farmId);
    const reason = editLockReason({ role, userId: user.id, record });
    if (reason) return { status: 403, error: `Forbidden: ${reason}` };
    return { record };
}

const toInt = (v) => (v === undefined || v === null || v === '' ? undefined : parseInt(v, 10));

export async function PUT(request, { params }) {
    const { recordId, farmId } = await params;
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { record, status, error } = await loadForChange(recordId, user, farmId);
    if (!record) return NextResponse.json({ error }, { status });

    try {
        const body = await request.json();
        const totalEggs = toInt(body.totalEggs) ?? record.totalEggs;
        const brokenEggs = toInt(body.brokenEggs) ?? record.brokenEggs;
        if (!Number.isInteger(totalEggs) || totalEggs < 0 || !Number.isInteger(brokenEggs) || brokenEggs < 0) {
            return NextResponse.json({ error: 'Egg numbers must be 0 or more.' }, { status: 422 });
        }

        const updated = await prisma.$transaction(async (tx) => {
            const after = await tx.eggProductionRecord.update({
                where: { id: recordId },
                data: { totalEggs, brokenEggs },
            });
            const delta = totalEggs - record.totalEggs;
            if (delta !== 0) {
                await tx.farmSummary.updateMany({
                    where: { farmId },
                    data: { totalEggsAvailable: { increment: delta } },
                });
            }
            await recordChange(tx, {
                farmId, flockId: record.flockId, recordType: 'EGG', recordId, action: 'UPDATE',
                userId: user.id, before: record, after, recordDate: record.date,
            });
            return after;
        });

        await logAction('INFO', `User ${user.id} updated egg production record ${recordId}.`, { userId: user.id, recordId });
        return NextResponse.json(updated, { status: 200 });
    } catch (error) {
        console.error('Failed to update egg production record:', error);
        await logAction('ERROR', `Failed to update egg production record ${recordId}. Error: ${error.message}`, { userId: user.id, recordId, error: error.stack });
        return NextResponse.json({ error: 'Failed to update egg production record' }, { status: 500 });
    }
}

export async function DELETE(request, { params }) {
    const { recordId, farmId } = await params;
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { record, status, error } = await loadForChange(recordId, user, farmId);
    // Already deleted (e.g. a retried sync request): treat as success.
    if (status === 404) return new Response(null, { status: 204 });
    if (!record) return NextResponse.json({ error }, { status });

    try {
        await prisma.$transaction(async (tx) => {
            await tx.eggProductionRecord.delete({ where: { id: recordId } });
            await tx.farmSummary.updateMany({
                where: { farmId },
                data: { totalEggsAvailable: { decrement: record.totalEggs } },
            });
            await recordChange(tx, {
                farmId, flockId: record.flockId, recordType: 'EGG', recordId, action: 'DELETE',
                userId: user.id, before: record, recordDate: record.date,
            });
        });

        await logAction('INFO', `User ${user.id} deleted egg production record ${recordId}.`, { userId: user.id, recordId });
        return new Response(null, { status: 204 });
    } catch (error) {
        console.error('Failed to delete egg production record:', error);
        await logAction('ERROR', `Failed to delete egg production record ${recordId}. Error: ${error.message}`, { userId: user.id, recordId, error: error.stack });
        return NextResponse.json({ error: 'Failed to delete egg production record' }, { status: 500 });
    }
}
