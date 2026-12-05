import crypto from 'crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import prisma from '@/app/lib/prisma';
import { sendPushNotification } from '@/app/lib/notificationService';

// Hamming distance (in bits) at or below which two 64-bit dHashes are
// considered the same picture (re-upload, crop, re-compression, or a
// photo of the same scene re-taken from almost the same position).
export const DUPLICATE_HASH_DISTANCE = 6;
// A photo synced more than this long after capture gets a LATE_UPLOAD flag.
const LATE_UPLOAD_HOURS = 48;
// A photo taken farther than this from the farm gets AWAY_FROM_FARM.
const MAX_DISTANCE_FROM_FARM_M = 1500;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_PHOTOS = 10;

let _s3;
function s3() {
  if (!_s3) {
    _s3 = new S3Client({
      region: process.env.B2_ENDPOINT.split('.')[1],
      endpoint: `https://${process.env.B2_ENDPOINT}`,
      credentials: {
        accessKeyId: process.env.B2_APPLICATION_KEY_ID,
        secretAccessKey: process.env.B2_APPLICATION_KEY,
      },
    });
  }
  return _s3;
}

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function hammingDistanceHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let distance = 0;
  for (let i = 0; i < a.length; i += 1) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

function metersBetween(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function uploadPhoto(farmId, recordId, photoId, buffer) {
  const key = `mortality/${farmId}/${recordId}/${photoId}.jpg`;
  await s3().send(
    new PutObjectCommand({
      Bucket: process.env.B2_BUCKET_NAME,
      Key: key,
      Body: buffer,
      ContentType: 'image/jpeg',
    }),
  );
  return `https://f003.backblazeb2.com/file/${process.env.B2_BUCKET_NAME}/${key}`;
}

/**
 * Parses a multipart mortality submission.
 * Fields: id, date, quantity, cause, latitude, longitude,
 *         photosMeta = JSON [{ dHash, capturedAt, latitude, longitude }]
 * Files:  photo0, photo1, ... (JPEG, one per photosMeta entry)
 */
export async function parseMortalityFormData(formData) {
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const body = {
    id: formData.get('id') || undefined,
    date: formData.get('date') || undefined,
    quantity: num(formData.get('quantity')),
    cause: formData.get('cause') || null,
    latitude: num(formData.get('latitude')),
    longitude: num(formData.get('longitude')),
    enteredAt: formData.get('enteredAt') || undefined,
  };

  let meta = [];
  try {
    meta = JSON.parse(formData.get('photosMeta') || '[]');
  } catch {
    meta = [];
  }

  const photos = [];
  for (let i = 0; i < Math.min(meta.length, MAX_PHOTOS); i += 1) {
    const file = formData.get(`photo${i}`);
    if (!file || typeof file.arrayBuffer !== 'function') continue;
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_PHOTO_BYTES) continue;
    // JPEG magic bytes: reject anything that is not a JPEG
    if (buffer[0] !== 0xff || buffer[1] !== 0xd8) continue;
    photos.push({
      buffer,
      dHash: String(meta[i]?.dHash || '').toLowerCase().slice(0, 16),
      capturedAt: meta[i]?.capturedAt ? new Date(meta[i].capturedAt) : new Date(),
      latitude: num(meta[i]?.latitude),
      longitude: num(meta[i]?.longitude),
    });
  }
  return { body, photos };
}

/**
 * Checks photos against each other and against every earlier mortality
 * photo on the farm, uploads them, and returns the DB rows to create
 * plus the warning flags for the record.
 */
export async function verifyAndStorePhotos({ farm, recordId, photos, recordLat, recordLng }) {
  const flags = new Set();
  if (photos.length === 0) flags.add('NO_PHOTO');

  const previous = photos.length
    ? await prisma.mortalityPhoto.findMany({
        where: { farmId: farm.id },
        select: { id: true, sha256: true, dHash: true },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      })
    : [];

  const now = Date.now();
  const rows = [];
  for (const photo of photos) {
    const photoId = crypto.randomUUID();
    const hash = sha256(photo.buffer);

    let duplicateOfId = null;
    const exact = previous.find((p) => p.sha256 === hash);
    if (exact) duplicateOfId = exact.id;
    if (!duplicateOfId && photo.dHash.length === 16) {
      const similar = previous.find(
        (p) => hammingDistanceHex(p.dHash, photo.dHash) <= DUPLICATE_HASH_DISTANCE,
      );
      if (similar) duplicateOfId = similar.id;
    }
    // The same picture submitted twice in one report
    const sameSubmission = rows.find(
      (r) => r.sha256 === hash || hammingDistanceHex(r.dHash, photo.dHash) <= DUPLICATE_HASH_DISTANCE,
    );
    if (duplicateOfId) flags.add('DUPLICATE_PHOTO');
    if (sameSubmission) flags.add('REPEATED_PHOTO');

    const captured = photo.capturedAt.getTime();
    if (Number.isNaN(captured) || captured - now > 10 * 60 * 1000) flags.add('CLOCK_MISMATCH');
    else if (now - captured > LATE_UPLOAD_HOURS * 3600 * 1000) flags.add('LATE_UPLOAD');

    const lat = photo.latitude ?? recordLat;
    const lng = photo.longitude ?? recordLng;
    if (lat == null || lng == null) flags.add('NO_LOCATION');
    else if (
      farm.latitude != null &&
      farm.longitude != null &&
      metersBetween(lat, lng, farm.latitude, farm.longitude) > MAX_DISTANCE_FROM_FARM_M
    ) {
      flags.add('AWAY_FROM_FARM');
    }

    const url = await uploadPhoto(farm.id, recordId, photoId, photo.buffer);
    rows.push({
      id: photoId,
      farmId: farm.id,
      url,
      sha256: hash,
      dHash: photo.dHash || '0000000000000000',
      capturedAt: Number.isNaN(captured) ? new Date() : photo.capturedAt,
      latitude: photo.latitude,
      longitude: photo.longitude,
      duplicateOfId,
    });
  }

  return { rows, flags: [...flags] };
}

/** Pushes a notification to the farm owner and managers about a pending report. */
export async function notifySupervisors({ farmId, excludeUserId, title, body, data }) {
  try {
    const farm = await prisma.farm.findUnique({
      where: { id: farmId },
      select: {
        owner: { select: { id: true, fcmToken: true } },
        users: {
          where: { role: { in: ['OWNER', 'MANAGER'] } },
          select: { user: { select: { id: true, fcmToken: true } } },
        },
      },
    });
    if (!farm) return;
    const targets = new Map();
    if (farm.owner?.fcmToken) targets.set(farm.owner.id, farm.owner.fcmToken);
    for (const fu of farm.users) {
      if (fu.user?.fcmToken) targets.set(fu.user.id, fu.user.fcmToken);
    }
    targets.delete(excludeUserId);
    await Promise.allSettled(
      [...targets.values()].map((token) => sendPushNotification(token, title, body, data)),
    );
  } catch (error) {
    console.error('notifySupervisors failed:', error);
  }
}

export async function notifyUser(userId, title, body, data) {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { fcmToken: true } });
    if (user?.fcmToken) await sendPushNotification(user.fcmToken, title, body, data);
  } catch (error) {
    console.error('notifyUser failed:', error);
  }
}

/** Shape returned to the app for one mortality record. */
export const mortalityInclude = {
  photos: {
    select: { id: true, url: true, capturedAt: true, duplicateOfId: true, latitude: true, longitude: true },
    orderBy: { createdAt: 'asc' },
  },
  recordedBy: { select: { id: true, name: true } },
  reviewedBy: { select: { id: true, name: true } },
};
