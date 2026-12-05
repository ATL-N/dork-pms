import prisma from '@/app/lib/prisma';

/**
 * Resolves the caller's role on a farm.
 * Returns 'OWNER' | 'MANAGER' | 'WORKER' | 'ADMIN' | null.
 * The farm owner is treated as OWNER even if they have no FarmUser row.
 */
export async function getFarmRole(user, farmId) {
  if (!user) return null;
  if (user.userType === 'ADMIN') return 'ADMIN';

  const farm = await prisma.farm.findUnique({
    where: { id: farmId },
    select: { ownerId: true },
  });
  if (!farm) return null;
  if (farm.ownerId === user.id) return 'OWNER';

  const farmUser = await prisma.farmUser.findUnique({
    where: { farmId_userId: { farmId, userId: user.id } },
    select: { role: true },
  });
  return farmUser?.role ?? null;
}

/** Owners, managers (supervisors) and admins can review and do headcounts. */
export function canSupervise(role) {
  return role === 'OWNER' || role === 'MANAGER' || role === 'ADMIN';
}

/** True when a Prisma error is a unique-constraint violation (record already exists). */
export function isUniqueViolation(error) {
  return error?.code === 'P2002';
}
