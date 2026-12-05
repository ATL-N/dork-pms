import { NextResponse } from 'next/server';
import prisma from '@/app/lib/prisma';
import { getCurrentUser } from '@/app/lib/session';
import { getFarmRole } from '@/app/lib/farmAccess';
import { recordCreated } from '@/app/lib/recordAudit';

export async function POST(request) {
    const currentUser = await getCurrentUser(request);
    if (!currentUser) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    try {
        const body = await request.json();
        const { birdSaleId, transactionId, farmId, flockId, date, quantity, revenue, customer } = body;

        if (!birdSaleId || !transactionId || !farmId || !flockId || !date || !quantity || !revenue) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }
        if (!(await getFarmRole(currentUser, farmId))) {
            return NextResponse.json({ error: "You don't have access to this farm" }, { status: 403 });
        }

        const result = await prisma.$transaction(async (tx) => {
            const transaction = await tx.transaction.upsert({
                where: { id: transactionId },
                update: {}, // Do nothing if it exists
                create: {
                    id: transactionId,
                    farmId,
                    date: new Date(date),
                    type: 'REVENUE',
                    category: 'Bird Sale',
                    amount: revenue,
                    customer,
                },
            });

            const birdSale = await tx.birdResale.create({
                data: {
                    id: birdSaleId,
                    flockId,
                    quantity,
                    revenue,
                    date: new Date(date),
                    recordedById: currentUser.id,
                },
            });

            const flock = await tx.flock.findUnique({ where: { id: flockId } });
            if (!flock || flock.farmId !== farmId) {
                throw Object.assign(new Error('Flock not found on this farm'), { http: 404 });
            }
            await recordCreated(tx, {
                farmId, flockId, recordType: 'BIRD_SALE', record: birdSale, userId: currentUser.id, enteredAtRaw: body.enteredAt,
            });
            const newQuantity = flock.quantity - quantity;

            await tx.flock.update({
                where: { id: flockId },
                data: {
                    quantity: newQuantity,
                    status: newQuantity <= 0 ? 'archived' : flock.status,
                },
            });

            return { birdSale, transaction };
        });

        return NextResponse.json(result, { status: 201 });

    } catch (error) {
      // Same client id sent twice (sync retry): the record already exists.
      if (error?.code === 'P2002') return NextResponse.json({ error: 'Already exists' }, { status: 409 });
        if (error.http === 404) return NextResponse.json({ error: error.message }, { status: 404 });
        console.error(`Error creating bird sale:`, error);
        return NextResponse.json({ error: 'Failed to create bird sale' }, { status: 500 });
    }
}
