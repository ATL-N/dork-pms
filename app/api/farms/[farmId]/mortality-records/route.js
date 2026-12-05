// app/api/farms/[farmId]/mortality-records/route.js
import { NextResponse } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { getCurrentUser } from '@/app/lib/session';
import { logAction } from '@/app/lib/logging';
import { getFarmRole } from '@/app/lib/farmAccess';
import { mortalityInclude } from '@/app/lib/mortalityVerification';

const prisma = new PrismaClient();

export async function GET(request, { params }) {
    const { farmId } = await params;
    const user = await getCurrentUser(request);

    if (!user) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    try {
        const role = await getFarmRole(user, farmId);

        if (!role) {
            return NextResponse.json({ error: 'You do not have permission to view these records.' }, { status: 403 });
        }

        // Optional ?status=PENDING filter (used by the owner's approval queue).
        // Optional ?days=N: only reports from the last N days (web review page).
        const searchParams = new URL(request.url).searchParams;
        const rawStatus = searchParams.get('status');
        const status = ['PENDING', 'APPROVED', 'REJECTED'].includes(rawStatus) ? rawStatus : null;
        const days = parseInt(searchParams.get('days') || '', 10);
        const since = Number.isInteger(days) && days > 0 ? new Date(Date.now() - Math.min(days, 365) * 86400000) : null;
        const records = await prisma.mortalityRecord.findMany({
            where: {
                flock: { farmId },
                ...(status ? { status } : {}),
                ...(since ? { date: { gte: since } } : {}),
            },
            include: { ...mortalityInclude, flock: { select: { id: true, name: true } } },
            orderBy: {
                date: 'asc',
            },
        });

        return NextResponse.json(records, { status: 200 });

    } catch (error) {
        await logAction(
            "ERROR",
            `Failed to fetch mortality records for farm ${farmId}. Error: ${error.message}`,
            { farmId, stack: error.stack, userId: user.id }
        );
        return NextResponse.json({ error: 'Failed to fetch mortality records' }, { status: 500 });
    }
}
