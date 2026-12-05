// Retired: changes to feed records go through
// /api/farms/[farmId]/flocks/[flockId]/feed-consumption/[recordId],
// which applies the edit locks, fixes the stock and keeps the edit history.
import { NextResponse } from 'next/server';

const gone = () =>
  NextResponse.json(
    { error: 'This address is no longer used. Please update the app.' },
    { status: 410 },
  );

export const PUT = gone;
export const DELETE = gone;
