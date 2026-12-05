
// app/api/farms/[farmId]/flocks/[flockId]/mortality-records/[recordId]/route.js
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { editLockReason, recordChange } from '@/app/lib/recordAudit';

async function checkPermissions(recordId, user, farmId, flockId) {
    const record = await prisma.mortalityRecord.findUnique({
        where: { id: recordId },
        include: { flock: true },
    });
    if (!record) {
        return { authorized: false, reason: 'Record not found' };
    }
    // Validate that the record belongs to the correct farm and flock from the URL
    if (record.flock.farmId !== farmId || record.flockId !== flockId) {
        return { authorized: false, reason: 'Record does not belong to this flock/farm' };
    }
    const role = await getFarmRole(user, farmId);
    const reason = editLockReason({ role, userId: user.id, record });
    if (reason) return { authorized: false, reason };
    return { authorized: true, reason: null, record };
}

export async function PUT(request, { params }) {
    const { recordId, farmId, flockId } = await params;
    const user = await getCurrentUser(request);

    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const { authorized, reason, record } = await checkPermissions(recordId, user, farmId, flockId);
    if (!authorized) {
        return NextResponse.json({ error: `Forbidden: ${reason}` }, { status: 403 });
    }

    try {
        const body = await request.json();
        const { quantity, cause } = body;
        const newQty = quantity ? parseInt(quantity, 10) : record.quantity;
        if (!Number.isInteger(newQty) || newQty <= 0) {
            return NextResponse.json({ error: 'Quantity must be a positive number.' }, { status: 422 });
        }

        const updatedRecord = await prisma.$transaction(async (tx) => {
            // Only approved deaths have been taken off the live count, so only
            // those need the flock adjusted when the number changes.
            const delta = newQty - record.quantity;
            if (record.status === 'APPROVED' && delta !== 0) {
                const flock = await tx.flock.findUnique({ where: { id: flockId } });
                if (delta > flock.quantity) {
                    throw Object.assign(new Error('Not enough birds in flock'), { http: 400 });
                }
                await tx.flock.update({
                    where: { id: flockId },
                    data: { quantity: flock.quantity - delta },
                });
            }
            const after = await tx.mortalityRecord.update({
                where: { id: recordId },
                data: { quantity: newQty, cause },
            });
            await recordChange(tx, {
                farmId, flockId, recordType: 'MORTALITY', recordId, action: 'UPDATE',
                userId: user.id, before: record, after, recordDate: record.date,
            });
            return after;
        });

        await logAction('INFO', `User ${user.id} updated mortality record ${recordId}.`, { userId: user.id, recordId });
        return NextResponse.json(updatedRecord, { status: 200 });

    } catch (error) {
        if (error.http === 400) {
            return NextResponse.json({ error: 'The flock does not have that many birds.' }, { status: 400 });
        }
        console.error("Failed to update mortality record:", error);
        await logAction('ERROR', `Failed to update mortality record ${recordId}. Error: ${error.message}`, { userId: user.id, recordId, error: error.stack });
        return NextResponse.json({ error: 'Failed to update mortality record' }, { status: 500 });
    }
}

export async function DELETE(request, { params }) {
    const { recordId, farmId, flockId } = await params;
    const user = await getCurrentUser(request);

    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const { authorized, reason, record } = await checkPermissions(recordId, user, farmId, flockId);
    if (!authorized) {
        // Already deleted (e.g. a retried sync request): treat as success.
        if (reason === 'Record not found') return new Response(null, { status: 204 });
        return NextResponse.json({ error: `Forbidden: ${reason}` }, { status: 403 });
    }

    try {
        await prisma.$transaction(async (tx) => {
            // Give the birds back to the live count if they had been deducted.
            if (record.status === 'APPROVED') {
                const flock = await tx.flock.findUnique({ where: { id: flockId } });
                await tx.flock.update({
                    where: { id: flockId },
                    data: {
                        quantity: flock.quantity + record.quantity,
                        // Re-open a flock that was archived only because deaths emptied it.
                        status: flock.quantity === 0 && flock.status === 'archived' ? 'active' : flock.status,
                    },
                });
            }
            await tx.mortalityRecord.delete({ where: { id: recordId } });
            await recordChange(tx, {
                farmId, flockId, recordType: 'MORTALITY', recordId, action: 'DELETE',
                userId: user.id, before: record, recordDate: record.date,
            });
        });

        await logAction('INFO', `User ${user.id} deleted mortality record ${recordId}.`, { userId: user.id, recordId });
        return new Response(null, { status: 204 });

    } catch (error) {
        console.error("Failed to delete mortality record:", error);
        await logAction('ERROR', `Failed to delete mortality record ${recordId}. Error: ${error.message}`, { userId: user.id, recordId, error: error.stack });
        return NextResponse.json({ error: 'Failed to delete mortality record' }, { status: 500 });
    }
}
