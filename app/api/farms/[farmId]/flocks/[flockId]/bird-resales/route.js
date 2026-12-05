// app/api/farms/[farmId]/flocks/[flockId]/bird-resales/route.js
import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { recordCreated } from '@/app/lib/recordAudit';
import { z } from 'zod';

const postBodySchema = z.object({
    quantity: z.number().int().positive("Quantity must be a positive number."),
    revenue: z.number().positive("Revenue must be a positive number."),
    notes: z.string().optional(),
});

export async function POST(request, { params }) {
    const user = await getCurrentUser(request);
    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const { farmId, flockId } = await params;
    
    try {
        const body = await request.json();
        const { quantity, revenue, notes } = postBodySchema.parse(body);

        const flock = await prisma.flock.findUnique({
            where: { id: flockId },
            select: { farmId: true, quantity: true, name: true }
        });

        if (!flock || flock.farmId !== farmId) {
            await logAction('WARN', `User ${user.id} failed to find flock ${flockId} in farm ${farmId}.`);
            return NextResponse.json({ error: 'Flock not found' }, { status: 404 });
        }

        if (!(await getFarmRole(user, farmId))) {
            await logAction('WARN', `User ${user.id} unauthorized to record bird sale for flock ${flockId}.`);
            return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
        }

        if (quantity > flock.quantity) {
            return NextResponse.json({ error: 'Cannot sell more birds than available in the flock.' }, { status: 400 });
        }

        const newQuantity = flock.quantity - quantity;
        const shouldArchive = newQuantity <= 0;

        const transactionResult = await prisma.$transaction(async (tx) => {
            const newSale = await tx.birdResale.create({
                data: {
                    flockId,
                    quantity,
                    revenue,
                    notes,
                    recordedById: user.id,
                    date: new Date(),
                },
            });

            const updatedFlock = await tx.flock.update({
                where: { id: flockId },
                data: {
                    quantity: {
                        decrement: quantity,
                    },
                    ...(shouldArchive && { status: 'archived' }),
                },
            });

            await tx.transaction.create({
                data: {
                    farmId,
                    type: 'REVENUE',
                    amount: revenue,
                    category: 'Bird Sale',
                    description: `Sale of ${quantity} birds from flock: ${flock.name}`,
                    customer: notes,
                    date: newSale.date,
                },
            });
            await recordCreated(tx, {
                farmId, flockId, recordType: 'BIRD_SALE', record: newSale, userId: user.id,
            });

            return { newSale, updatedFlock };
        });

        await logAction('INFO', `Recorded sale of ${quantity} birds from flock ${flockId}`, { 
            userId: user.id, 
            farmId,
            saleId: transactionResult.newSale.id 
        });

        if (shouldArchive) {
            await logAction('INFO', `Flock ${flockId} was automatically archived due to zero quantity.`, { 
                userId: user.id, 
                farmId 
            });
        }

        return NextResponse.json(transactionResult.newSale, { status: 201 });

    } catch (error) {
        console.error('Error recording bird sale:', error);
        if (error instanceof z.ZodError) {
            return NextResponse.json({ error: error.issues }, { status: 422 });
        }
        await logAction('ERROR', `Error recording bird sale: ${error.message}`, { userId: user.id, farmId });
        return NextResponse.json({ error: 'Failed to record bird sale' }, { status: 500 });
    }
}
