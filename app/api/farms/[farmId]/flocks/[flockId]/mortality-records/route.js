// app/api/farms/[farmId]/flocks/[flockId]/mortality-records/route.js
import { NextResponse } from "next/server";
import { PrismaClient } from "@prisma/client";
import { getCurrentUser } from "@/app/lib/session";
import { z } from "zod";
import { getFarmRole } from "@/app/lib/farmAccess";
import { recordCreated } from "@/app/lib/recordAudit";
import {
  parseMortalityFormData,
  verifyAndStorePhotos,
  notifySupervisors,
  mortalityInclude,
} from "@/app/lib/mortalityVerification";

const prisma = new PrismaClient();

export async function GET(request, { params }) {
  const { farmId, flockId } = await params;
  const user = await getCurrentUser(request);

  if (!user) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const farmAccess = await prisma.farmUser.findUnique({
    where: {
      farmId_userId: {
        farmId: farmId,
        userId: user.id,
      },
    },
  });

  if (!farmAccess && user.userType !== 'ADMIN') {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const page = parseInt(searchParams.get('page') || '0');
  const limit = parseInt(searchParams.get('limit') || '10');
  const sortBy = searchParams.get('sortBy') || 'date';
  const sortOrder = searchParams.get('sortOrder') || 'desc';

  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  try {
    const records = await prisma.mortalityRecord.findMany({
      where: {
        flockId: flockId,
        date: {
          gte: thirtyDaysAgo,
        },
      },
      include: { flock: true, ...mortalityInclude },
      orderBy: {
        [sortBy]: sortOrder,
      },
      skip: page * limit,
      take: limit,
    });

    return NextResponse.json(records, { status: 200 });
  } catch (error) {
    console.error("Failed to fetch mortality records:", error);
    return NextResponse.json({ error: 'Failed to fetch mortality records' }, { status: 500 });
  }
}

const paramsSchema = z.object({
  farmId: z.string(),
  flockId: z.string(),
});

const postBodySchema = z.object({
  id: z.string().min(1).optional(),
  quantity: z.number().int().positive(),
  cause: z.string().nullable().optional(),
  date: z.string().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  enteredAt: z.string().optional(),
});

/**
 * Records dead birds.
 * Accepts JSON (web) or multipart/form-data with live-camera photos (mobile).
 * - WORKER reports are saved as PENDING and do NOT reduce the flock count
 *   until an owner/manager approves them.
 * - OWNER / MANAGER / ADMIN reports are APPROVED immediately.
 * - Idempotent: re-sending a record with the same id returns the existing one
 *   (the phone retries when the connection drops mid-request).
 */
export async function POST(req, { params }) {
  try {
    const { farmId, flockId } = paramsSchema.parse(await params);

    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const role = await getFarmRole(currentUser, farmId);
    if (!role) {
      return NextResponse.json({ error: "You don't have access to this farm" }, { status: 403 });
    }

    const isMultipart = (req.headers.get("content-type") || "").includes("multipart/form-data");
    let rawBody;
    let photos = [];
    if (isMultipart) {
      ({ body: rawBody, photos } = await parseMortalityFormData(await req.formData()));
    } else {
      rawBody = await req.json();
    }
    const body = postBodySchema.parse(rawBody);

    if (body.id) {
      const existing = await prisma.mortalityRecord.findUnique({
        where: { id: body.id },
        include: mortalityInclude,
      });
      if (existing) return NextResponse.json(existing, { status: 200 });
    }

    const flock = await prisma.flock.findUnique({
      where: { id: flockId },
      include: { farm: { select: { id: true, latitude: true, longitude: true } } },
    });
    if (!flock || flock.farmId !== farmId) {
      return NextResponse.json({ error: "Flock not found on this farm" }, { status: 404 });
    }
    if (body.quantity > flock.quantity) {
      return NextResponse.json(
        { error: `Cannot record ${body.quantity} dead birds: the flock only has ${flock.quantity}.` },
        { status: 400 },
      );
    }

    const needsReview = role === "WORKER";
    const recordId = body.id || crypto.randomUUID();

    const { rows: photoRows, flags } = await verifyAndStorePhotos({
      farm: flock.farm,
      recordId,
      photos,
      recordLat: body.latitude ?? null,
      recordLng: body.longitude ?? null,
    });
    // Owners/managers recording on the web are not required to attach photos.
    const recordFlags = needsReview ? flags : flags.filter((f) => f !== "NO_PHOTO" && f !== "NO_LOCATION");

    const newRecord = await prisma.$transaction(async (tx) => {
      const created = await tx.mortalityRecord.create({
        data: {
          id: recordId,
          flockId,
          date: body.date ? new Date(body.date) : new Date(),
          quantity: body.quantity,
          cause: body.cause ?? null,
          recordedById: currentUser.id,
          status: needsReview ? "PENDING" : "APPROVED",
          reviewedById: needsReview ? null : currentUser.id,
          reviewedAt: needsReview ? null : new Date(),
          flags: recordFlags,
          latitude: body.latitude ?? null,
          longitude: body.longitude ?? null,
          photos: { create: photoRows },
        },
        include: mortalityInclude,
      });
      await recordCreated(tx, {
        farmId, flockId, recordType: "MORTALITY", record: created, userId: currentUser.id, enteredAtRaw: body.enteredAt,
      });

      if (!needsReview) {
        const fresh = await tx.flock.findUnique({ where: { id: flockId } });
        const newQuantity = Math.max(0, fresh.quantity - body.quantity);
        await tx.flock.update({
          where: { id: flockId },
          data: { quantity: newQuantity, status: newQuantity <= 0 ? "archived" : fresh.status },
        });
      }
      return created;
    });

    if (needsReview) {
      const warn = recordFlags.length ? " ⚠ Needs a careful look." : "";
      const title = "Dead birds reported – approval needed";
      const text = `${currentUser.name || "A worker"} reported ${body.quantity} dead in ${flock.name}.${warn}`;
      await notifySupervisors({
        farmId,
        excludeUserId: currentUser.id,
        title,
        body: text,
        data: { action: "review_mortality", farmId, recordId, title, body: text },
      });
    }

    return NextResponse.json(newRecord, { status: 201 });
  } catch (error) {
    console.error("Error creating mortality record:", error);
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues }, { status: 422 });
    }
    if (error?.code === "P2002") {
      return NextResponse.json({ error: "Record already exists" }, { status: 409 });
    }
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
