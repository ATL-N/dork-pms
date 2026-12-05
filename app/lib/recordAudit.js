// Edit history and edit locks for farm records (eggs, feed, deaths, bird sales).
//
// Every create / change / delete is written to RecordChange inside the same
// database transaction as the change itself, so the history cannot be skipped.
// This file has no database imports: callers pass in the Prisma client or
// transaction, which keeps the rules easy to test.

const DAY_MS = 24 * 60 * 60 * 1000;

// Typed in this many days (or more) after the day the record is about.
export const LATE_ENTRY_DAYS = 2;
// Reached the server this long after it was typed in.
export const LATE_SYNC_HOURS = 48;
// Workers cannot change records from this hour (server time) onwards.
export const WORKER_EDIT_CUTOFF_HOUR = 19;
// Owners can change records for this many days after they were received.
export const OWNER_EDIT_DAYS = 3;

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/**
 * The device time a record was typed in, sent by the app as `enteredAt`.
 * Never later than now (a device clock set ahead must not hide lateness).
 * Missing or invalid → now.
 */
export function parseEnteredAt(value, now = new Date()) {
  if (!value) return now;
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d > now) return now;
  return d;
}

/** Warning flags for a newly received record. */
export function entryFlags({ recordDate, enteredAt, receivedAt = new Date() }) {
  const flags = [];
  if (recordDate && enteredAt) {
    const days = Math.round((startOfDay(enteredAt) - startOfDay(recordDate)) / DAY_MS);
    if (days >= LATE_ENTRY_DAYS) flags.push('LATE_ENTRY');
  }
  if (enteredAt && receivedAt - enteredAt >= LATE_SYNC_HOURS * 60 * 60 * 1000) {
    flags.push('LATE_SYNC');
  }
  return flags;
}

/**
 * Whether [role] may change or delete [record] now. Returns null when
 * allowed, else a reason to show the user.
 *
 * The clock starts when the server received the record (createdAt), so a
 * worker who was offline is not locked out of fixing their own entry.
 *  - Workers: only their own records, on the day they were sent, before 7 PM.
 *    Death reports are locked once reviewed.
 *  - Managers: on the day the record was sent.
 *  - Owners: within 3 days.
 */
export function editLockReason({ role, userId, record, now = new Date() }) {
  if (role === 'ADMIN') return null;
  const received = new Date(record.createdAt);
  if (role === 'OWNER') {
    if (now - received > OWNER_EDIT_DAYS * DAY_MS) {
      return `Records can only be changed within ${OWNER_EDIT_DAYS} days.`;
    }
    return null;
  }
  if (role === 'MANAGER') {
    if (received < startOfDay(now)) return 'Managers can only change records on the day they were entered.';
    return null;
  }
  if (role === 'WORKER') {
    if (record.recordedById !== userId) return 'You can only change your own records.';
    if (record.status && record.status !== 'PENDING') {
      return 'This report has already been reviewed and is locked.';
    }
    if (received < startOfDay(now)) return 'You can only change records on the day you entered them.';
    if (now.getHours() >= WORKER_EDIT_CUTOFF_HOUR) return 'Records are locked after 7 PM.';
    return null;
  }
  return 'You do not have a role on this farm.';
}

const FIELDS = {
  EGG: ['date', 'totalEggs', 'brokenEggs', 'averageWeight', 'recordedById'],
  FEED: ['date', 'quantity', 'inventoryLotId', 'recordedById'],
  MORTALITY: ['date', 'quantity', 'cause', 'status', 'recordedById'],
  BIRD_SALE: ['date', 'quantity', 'revenue', 'recordedById'],
};

/** The parts of a record worth keeping in the history. */
export function snapshot(recordType, record) {
  if (!record) return null;
  const out = {};
  for (const f of FIELDS[recordType] ?? []) {
    if (record[f] !== undefined) out[f] = record[f] instanceof Date ? record[f].toISOString() : record[f];
  }
  return out;
}

/**
 * Writes one history row. Pass the transaction client as [db] so the row is
 * saved together with the change.
 */
export function recordChange(db, {
  farmId,
  flockId,
  recordType,
  recordId,
  action,
  userId,
  before,
  after,
  recordDate,
  enteredAt,
  flags = [],
}) {
  return db.recordChange.create({
    data: {
      farmId,
      flockId: flockId ?? null,
      recordType,
      recordId,
      action,
      changedById: userId,
      recordDate: recordDate ?? null,
      enteredAt: enteredAt ?? null,
      before: snapshot(recordType, before) ?? undefined,
      after: snapshot(recordType, after) ?? undefined,
      flags,
    },
  });
}

/** History row for a newly received record, with lateness flags. */
export function recordCreated(db, { farmId, flockId, recordType, record, userId, enteredAtRaw, now = new Date() }) {
  const enteredAt = parseEnteredAt(enteredAtRaw, now);
  return recordChange(db, {
    farmId,
    flockId,
    recordType,
    recordId: record.id,
    action: 'CREATE',
    userId,
    after: record,
    recordDate: record.date,
    enteredAt,
    flags: entryFlags({ recordDate: record.date, enteredAt, receivedAt: now }),
  });
}
