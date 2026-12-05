// app/api/farms/[farmId]/flocks/[flockId]/feed-consumption/[recordId]/route.js
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { editLockReason, recordChange } from '@/app/lib/recordAudit';

async function loadForChange(recordId, user, farmId, flockId) {
    const record = await prisma.feedConsumption.findUnique({
        where: { id: recordId },
        include: { flock: { select: { farmId: true } } },
    });
    if (!record || record.flockId !== flockId || record.flock.farmId !== farmId) {
        return { status: 404, error: 'Feed record not found' };
    }
    const role = await getFarmRole(user, farmId);
    const reason = editLockReason({ role, userId: user.id, record });
    if (reason) {
        await logAction('WARN', `User ${user.id} was refused a change to feed record ${recordId}: ${reason}`);
        return { status: 403, error: `Forbidden: ${reason}` };
    }
    return { record };
}

export async function PUT(request, { params }) {
    const { farmId, flockId, recordId } = await params;
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

    const { record, status, error } = await loadForChange(recordId, user, farmId, flockId);
    if (!record) return NextResponse.json({ error }, { status });

    try {
        const body = await request.json();
        const quantity = body.quantity === undefined ? record.quantity : parseFloat(body.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
            return NextResponse.json({ error: 'Quantity must be more than 0.' }, { status: 422 });
        }

        const updated = await prisma.$transaction(async (tx) => {
            // Feed comes out of the stock lot it was taken from: put back or
            // take out the difference.
            const delta = quantity - record.quantity;
            if (delta !== 0) {
                const lot = await tx.inventoryLot.findUnique({ where: { id: record.inventoryLotId } });
                if (lot) {
                    if (delta > lot.remainingQuantity) {
                        throw Object.assign(new Error(`Not enough feed left in that stock. Available: ${lot.remainingQuantity}.`), { http: 400 });
                    }
                    await tx.inventoryLot.update({
                        where: { id: lot.id },
                        data: { remainingQuantity: { decrement: delta } },
                    });
                }
            }
            const after = await tx.feedConsumption.update({ where: { id: recordId }, data: { quantity } });
            await recordChange(tx, {
                farmId, flockId, recordType: 'FEED', recordId, action: 'UPDATE',
                userId: user.id, before: record, after, recordDate: record.date,
            });
            return after;
        });

        await logAction('INFO', `User ${user.id} updated feed consumption record ${recordId}.`, { userId: user.id, recordId });
        return NextResponse.json(updated, { status: 200 });
    } catch (error) {
        if (error.http === 400) return NextResponse.json({ error: error.message }, { status: 400 });
        console.error('Failed to update feed consumption record:', error);
        await logAction('ERROR', `Failed to update feed consumption record ${recordId}. Error: ${error.message}`, { userId: user.id, recordId, error: error.stack });
        return NextResponse.json({ error: 'Failed to update feed consumption record' }, { status: 500 });
    }
}

export async function DELETE(request, { params }) {
    const { farmId, flockId, recordId } = await params;
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { record, status, error } = await loadForChange(recordId, user, farmId, flockId);
    // Already deleted (e.g. a retried sync request): treat as success.
    if (status === 404) return new Response(null, { status: 204 });
    if (!record) return NextResponse.json({ error }, { status });

    try {
        await prisma.$transaction(async (tx) => {
            await tx.feedConsumption.delete({ where: { id: recordId } });
            // Put the feed back into the stock lot it came from.
            await tx.inventoryLot.updateMany({
                where: { id: record.inventoryLotId },
                data: { remainingQuantity: { increment: record.quantity } },
            });
            await recordChange(tx, {
                farmId, flockId, recordType: 'FEED', recordId, action: 'DELETE',
                userId: user.id, before: record, recordDate: record.date,
            });
        });

        await logAction('INFO', `User ${user.id} deleted feed consumption record ${recordId}.`, { userId: user.id, farmId, flockId });
        return new Response(null, { status: 204 });
    } catch (error) {
        console.error('Error deleting feed consumption record:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
