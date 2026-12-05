import { PrismaClient } from '@prisma/client';
import { getSession } from 'next-auth/react';
import { getUserFarmRole } from '../../../../lib/auth';

const prisma = new PrismaClient();

// Retired: bird sales are recorded through
// /api/farms/[farmId]/flocks/[flockId]/bird-resales or /api/finances/bird-sales,
// which check the flock and keep the edit history.
export async function POST() {
  return new Response(JSON.stringify({ error: 'This address is no longer used. Please update the app.' }), { status: 410 });
}

export async function GET(request, { params }) {
  const session = await getSession({ req: request });
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }

  const { farmId } = await params;
  const userId = session.user.id;

  const role = await getUserFarmRole(userId, farmId);
  if (!role) {
    return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
  }

  try {
    const resales = await prisma.birdResale.findMany({
      where: {
        flock: {
          farmId: farmId,
        },
      },
      include: { flock: true, recordedBy: true },
      orderBy: { date: 'desc' },
    });
    return new Response(JSON.stringify(resales), { status: 200 });
  } catch (error) {
    console.error("Failed to fetch bird resales:", error);
    return new Response(JSON.stringify({ error: 'Failed to fetch bird resales' }), { status: 500 });
  }
}
