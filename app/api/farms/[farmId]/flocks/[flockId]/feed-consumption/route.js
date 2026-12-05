// app/api/farms/[farmId]/flocks/[flockId]/feed-consumption/route.js
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { recordCreated } from '@/app/lib/recordAudit';

export async function POST(request, { params }) {
    const { farmId, flockId } = await params;
    const user = await getCurrentUser(request);

    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    try {
        if (!(await getFarmRole(user, farmId))) {
            return NextResponse.json({ error: 'You do not have access to this farm.' }, { status: 403 });
        }

        const data = await request.json();
        const {
            id: consumptionId,
            inventoryLotId,
            quantity,
            date,
            enteredAt,
        } = data;

        if (!consumptionId || !inventoryLotId || !quantity || !date) {
            return NextResponse.json({ error: 'Missing required fields in payload' }, { status: 400 });
        }

        const result = await prisma.$transaction(async (tx) => {
            // 1. Get the inventory lot to ensure it exists and has enough stock
            const lot = await tx.inventoryLot.findUnique({
                where: { id: inventoryLotId },
            });

            if (!lot) {
                throw Object.assign(new Error(`Feed stock lot not found. It may have been deleted.`), { http: 400 });
            }

            if (lot.remainingQuantity < quantity) {
                throw Object.assign(new Error(`Not enough feed in stock. Available: ${lot.remainingQuantity}, needed: ${quantity}.`), { http: 400 });
            }

            // 2. Create the feed consumption record
            const newConsumption = await tx.feedConsumption.create({
                data: {
                    id: consumptionId,
                    flockId,
                    inventoryLotId,
                    quantity,
                    date: new Date(date),
                    // Always the signed-in user, never a name sent by the app.
                    recordedById: user.id,
                },
            });

            const flock = await tx.flock.findUnique({ where: { id: flockId }, select: { farmId: true } });
            if (!flock || flock.farmId !== farmId) {
                throw Object.assign(new Error('Flock not found in this farm.'), { http: 400 });
            }
            await recordCreated(tx, {
                farmId, flockId, recordType: 'FEED', record: newConsumption, userId: user.id, enteredAtRaw: enteredAt,
            });

            // 3. Update the inventory lot's remaining quantity
            await tx.inventoryLot.update({
                where: { id: inventoryLotId },
                data: {
                    remainingQuantity: {
                        decrement: quantity,
                    },
                },
            });

            return newConsumption;
        });

        await logAction(
            'INFO',
            `User ${user.email} recorded feed consumption of ${quantity} for flock ${flockId}`,
            { farmId, flockId, consumptionId: result.id }
        );

        return NextResponse.json(result, { status: 201 });

    } catch (error) {
      // Same client id sent twice (sync retry): the record already exists.
      if (error?.code === 'P2002') return NextResponse.json({ error: 'Already exists' }, { status: 409 });
        // Business-rule failures must not be retried forever by the app.
        if (error.http === 400) return NextResponse.json({ error: error.message }, { status: 400 });
        console.error('Failed to record feed consumption:', error);
        await logAction(
            'ERROR',
            `Failed to record feed consumption for flock ${flockId}. Error: ${error.message}`,
            { farmId, flockId, stack: error.stack }
        );
        return NextResponse.json({ error: `Failed to record feed consumption: ${error.message}` }, { status: 500 });
    }
}
