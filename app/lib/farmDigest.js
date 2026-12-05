// "Yesterday on the farm": the morning summary pushed to owners and managers.
//
// collectDigest() reads one farm's numbers for one day; digestMessage() turns
// them into a short notification. The wording never accuses anyone: lower
// numbers can have honest reasons, so it says what changed and where to look.

const DAY_MS = 24 * 60 * 60 * 1000;
// Eggs this far below the usual day are worth a mention.
export const EGG_DROP_SHARE = 0.1;

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

const sum = (rows, f) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);

/** Numbers for [farmId] on the day before [now]. [db] is the Prisma client. */
export async function collectDigest(db, farmId, now = new Date()) {
  const dayEnd = startOfDay(now);
  const dayStart = new Date(dayEnd.getTime() - DAY_MS);
  const weekStart = new Date(dayStart.getTime() - 7 * DAY_MS);

  const flocks = await db.flock.findMany({
    where: { farmId, status: 'active' },
    select: { id: true, name: true, type: true },
  });
  if (flocks.length === 0) return null;
  const ids = flocks.map((f) => f.id);
  const laying = flocks.filter((f) => f.type === 'LAYER' || f.type === 'BREEDER');

  const [eggs, feed, deaths, pending, sales, changes] = await Promise.all([
    db.eggProductionRecord.findMany({
      where: { flockId: { in: ids }, date: { gte: weekStart, lt: dayEnd } },
      select: { flockId: true, date: true, totalEggs: true },
    }),
    db.feedConsumption.findMany({
      where: { flockId: { in: ids }, date: { gte: dayStart, lt: dayEnd } },
      select: { flockId: true },
    }),
    db.mortalityRecord.findMany({
      where: { flockId: { in: ids }, date: { gte: dayStart, lt: dayEnd }, status: { not: 'REJECTED' } },
      select: { quantity: true },
    }),
    db.mortalityRecord.count({ where: { flockId: { in: ids }, status: 'PENDING' } }),
    db.birdResale.findMany({
      where: { flockId: { in: ids }, date: { gte: dayStart, lt: dayEnd } },
      select: { quantity: true },
    }),
    db.recordChange.findMany({
      where: { farmId, createdAt: { gte: dayStart, lt: dayEnd } },
      select: { action: true, recordType: true, before: true, after: true, flags: true, changedById: true },
    }),
  ]);

  const yesterdayEggs = eggs.filter((e) => e.date >= dayStart);
  const eggFlocks = new Set(yesterdayEggs.map((e) => e.flockId));
  // Compare only the houses that have a record yesterday.
  const earlier = eggs.filter((e) => e.date < dayStart && eggFlocks.has(e.flockId));
  // Usual day: the average of the earlier days that have records.
  const earlierDays = new Set(earlier.map((e) => startOfDay(e.date).getTime()));
  const usualEggs = earlierDays.size >= 3 ? sum(earlier, (e) => e.totalEggs) / earlierDays.size : null;

  const fedFlocks = new Set(feed.map((f) => f.flockId));

  let eggsTakenOff = 0;
  let recordsRemoved = 0;
  let edits = 0;
  let late = 0;
  for (const c of changes) {
    if (c.action === 'CREATE') {
      if ((c.flags ?? []).includes('LATE_ENTRY')) late++;
      continue;
    }
    // Approving or rejecting a death report is not an edit.
    const onlyStatus = c.recordType === 'MORTALITY' && c.before && c.after && c.before.quantity === c.after.quantity && c.before.status !== c.after.status;
    if (onlyStatus) continue;
    edits++;
    if (c.action === 'DELETE') recordsRemoved++;
    if (c.recordType === 'EGG') {
      const before = c.before?.totalEggs ?? 0;
      const after = c.action === 'DELETE' ? 0 : (c.after?.totalEggs ?? before);
      if (after < before) eggsTakenOff += before - after;
    }
  }

  return {
    day: dayStart,
    eggs: laying.length ? sum(yesterdayEggs, (e) => e.totalEggs) : null,
    usualEggs,
    deaths: sum(deaths, (d) => d.quantity),
    birdsSold: sum(sales, (s) => s.quantity),
    pendingReports: pending,
    noEggRecord: laying.filter((f) => !eggFlocks.has(f.id)).map((f) => f.name),
    noFeedRecord: flocks.filter((f) => !fedFlocks.has(f.id)).map((f) => f.name),
    edits,
    eggsTakenOff,
    recordsRemoved,
    lateEntries: late,
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function names(list) {
  if (list.length <= 2) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`;
}

/**
 * { title, body, needsAttention } for a digest, or null when there is
 * nothing at all to say.
 */
export function digestMessage(farmName, d) {
  if (!d) return null;
  const parts = [];
  const worries = [];

  if (d.eggs !== null && d.eggs !== undefined) {
    if (d.usualEggs && d.eggs > 0) {
      const change = (d.eggs - d.usualEggs) / d.usualEggs;
      const pct = Math.round(Math.abs(change) * 100);
      if (change <= -EGG_DROP_SHARE) {
        worries.push(`${d.eggs.toLocaleString('en')} eggs, ${pct}% below a usual day`);
      } else {
        parts.push(`${d.eggs.toLocaleString('en')} eggs${pct >= 3 ? ` (${pct}% ${change < 0 ? 'below' : 'above'} usual)` : ''}`);
      }
    } else if (d.eggs > 0) {
      parts.push(`${d.eggs.toLocaleString('en')} eggs`);
    }
  }
  if (d.deaths > 0) parts.push(plural(d.deaths, 'death'));
  if (d.birdsSold > 0) parts.push(`${plural(d.birdsSold, 'bird')} sold`);

  if (d.noEggRecord.length) worries.push(`no egg record for ${names(d.noEggRecord)}`);
  if (d.noFeedRecord.length) worries.push(`no feed record for ${names(d.noFeedRecord)}`);
  if (d.pendingReports > 0) worries.push(`${plural(d.pendingReports, 'death report')} to check`);
  if (d.eggsTakenOff > 0) worries.push(`${d.eggsTakenOff.toLocaleString('en')} eggs taken off the records`);
  if (d.recordsRemoved > 0) worries.push(`${plural(d.recordsRemoved, 'record')} deleted`);
  else if (d.edits > 0 && d.eggsTakenOff === 0) parts.push(`${plural(d.edits, 'record')} changed`);
  if (d.lateEntries >= 2) worries.push(`${plural(d.lateEntries, 'record')} typed in days late`);

  if (!parts.length && !worries.length) return null;
  const sentence = (list) => list.join(', ');
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const body = [parts.length ? capital(sentence(parts)) + '.' : null, worries.length ? `Check: ${sentence(worries)}.` : null]
    .filter(Boolean)
    .join(' ');
  return {
    title: worries.length ? `Yesterday on ${farmName}: ${plural(worries.length, 'thing')} to check` : `Yesterday on ${farmName}`,
    body,
    needsAttention: worries.length > 0,
  };
}

/** Farm owner plus OWNER / MANAGER members, each once, with a push token. */
export function digestRecipients(farm) {
  const out = new Map();
  if (farm.owner?.fcmToken) out.set(farm.owner.id, farm.owner);
  for (const fu of farm.users ?? []) {
    if ((fu.role === 'OWNER' || fu.role === 'MANAGER') && fu.user?.fcmToken) out.set(fu.user.id, fu.user);
  }
  return [...out.values()];
}
