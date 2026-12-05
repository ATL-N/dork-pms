// app/production/mortality/page.jsx
// Dead-bird reports: owners and managers approve or reject workers' reports;
// workers see what happened to theirs. Only approved deaths come off the
// flock's bird count.
"use client";

import React, { useState, useEffect, useCallback, useMemo, Suspense } from "react";
import { useSession } from "next-auth/react";
import { Home, Check, X, Clock, ShieldCheck, Ban, AlertTriangle, Camera, ImageOff } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from "recharts";
import { format, subDays, startOfDay } from "date-fns";
import LoadingSpinner from "../../components/LoadingSpinner";
import { useNotification } from "../../context/NotificationContext";
import { useFarm } from "@/app/context/FarmContext";

const DAYS = 30;

// Plain-language meaning of each warning the server puts on a report.
const FLAG_INFO = {
  DUPLICATE_PHOTO: { label: "Photo used before", why: "This photo looks the same as one sent with an earlier report.", serious: true },
  REPEATED_PHOTO: { label: "Same photo twice", why: "The same photo was attached more than once to this report.", serious: true },
  AWAY_FROM_FARM: { label: "Taken away from the farm", why: "The phone's location was more than 1.5 km from the farm.", serious: true },
  NO_PHOTO: { label: "No photo", why: "The report was sent without a photo.", serious: true },
  NO_LOCATION: { label: "No location", why: "The phone did not share where the photo was taken.", serious: false },
  CLOCK_MISMATCH: { label: "Phone clock wrong", why: "The photo time is ahead of the server's time.", serious: false },
  LATE_UPLOAD: { label: "Sent late", why: "The photo reached the server more than 2 days after it was taken (often just no signal).", serious: false },
};

const STATUS = {
  PENDING: { label: "Waiting", icon: Clock, className: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" },
  APPROVED: { label: "Approved", icon: ShieldCheck, className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" },
  REJECTED: { label: "Rejected", icon: Ban, className: "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
};

const TABS = [
  { key: "PENDING", label: "Waiting" },
  { key: "APPROVED", label: "Approved" },
  { key: "REJECTED", label: "Rejected" },
  { key: "ALL", label: "All" },
];

function StatusBadge({ status }) {
  const s = STATUS[status] ?? STATUS.APPROVED;
  const Icon = s.icon;
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold ${s.className}`}>
      <Icon size={14} aria-hidden="true" />
      {s.label}
    </span>
  );
}

function FlagChip({ code }) {
  const f = FLAG_INFO[code] ?? { label: code, why: "", serious: false };
  return (
    <span
      title={f.why}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium ${
        f.serious
          ? "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200"
          : "bg-[color:var(--accent)] text-[color:var(--muted-foreground)]"
      }`}
    >
      {f.serious && <AlertTriangle size={12} aria-hidden="true" />}
      {f.label}
    </span>
  );
}

function DeathsChart({ records }) {
  const data = useMemo(() => {
    const today = startOfDay(new Date());
    const days = [];
    for (let i = DAYS - 1; i >= 0; i--) {
      const d = subDays(today, i);
      days.push({ key: format(d, "yyyy-MM-dd"), label: format(d, "d MMM"), Approved: 0, Waiting: 0, Rejected: 0 });
    }
    const byKey = Object.fromEntries(days.map((d) => [d.key, d]));
    for (const r of records) {
      const row = byKey[format(new Date(r.date), "yyyy-MM-dd")];
      if (!row) continue;
      const k = r.status === "PENDING" ? "Waiting" : r.status === "REJECTED" ? "Rejected" : "Approved";
      row[k] += r.quantity;
    }
    return days;
  }, [records]);

  return (
    <div className="h-56" role="img" aria-label={`Dead birds reported per day for the last ${DAYS} days`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={24} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
          <Tooltip cursor={{ fill: "rgba(0,0,0,0.05)" }} />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="Approved" stackId="d" fill="#10b981" />
          <Bar dataKey="Waiting" stackId="d" fill="#f59e0b" />
          <Bar dataKey="Rejected" stackId="d" fill="#94a3b8" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function ReportCard({ report, canReview, currentUserId, isOwner, busy, onReview, onOpenPhoto }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const flags = report.flags ?? [];
  const serious = flags.some((f) => FLAG_INFO[f]?.serious);
  // Managers cannot approve their own reports; owners can.
  const ownReport = report.recordedById === currentUserId;
  const mayReview = canReview && report.status === "PENDING" && (isOwner || !ownReport);

  return (
    <article
      className={`bg-[color:var(--card)] rounded-lg p-4 border ${
        report.status === "PENDING" && serious ? "border-red-300 dark:border-red-800" : "border-[color:var(--border)]"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold text-lg">
            {report.quantity} {report.quantity === 1 ? "bird" : "birds"}
            {report.flock?.name ? <span className="font-normal text-[color:var(--muted-foreground)]"> · {report.flock.name}</span> : null}
          </h3>
          <p className="text-sm text-[color:var(--muted-foreground)]">
            {format(new Date(report.date), "EEE d MMM yyyy")} · reported by {report.recordedBy?.name || "someone"}
            {report.cause ? ` · cause: ${report.cause}` : ""}
          </p>
        </div>
        <StatusBadge status={report.status} />
      </div>

      <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
        {(report.photos ?? []).length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-[color:var(--muted-foreground)]">
            <ImageOff size={18} aria-hidden="true" /> No photo
          </div>
        ) : (
          report.photos.map((p, i) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onOpenPhoto(p)}
              className={`relative shrink-0 rounded-md overflow-hidden border-2 ${p.duplicateOfId ? "border-red-500" : "border-transparent"}`}
              aria-label={`Open photo ${i + 1}${p.duplicateOfId ? " (used before)" : ""}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-24 w-24 object-cover" loading="lazy" />
              {p.duplicateOfId && (
                <span className="absolute bottom-0 inset-x-0 bg-red-600 text-white text-[10px] font-semibold text-center">Used before</span>
              )}
            </button>
          ))
        )}
      </div>

      {flags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {flags.map((f) => (
            <FlagChip key={f} code={f} />
          ))}
        </div>
      )}

      {report.status !== "PENDING" && report.reviewedBy && (
        <p className="mt-3 text-sm text-[color:var(--muted-foreground)]">
          {report.status === "REJECTED" ? "Rejected" : "Approved"} by {report.reviewedBy.name}
          {report.reviewedAt ? ` on ${format(new Date(report.reviewedAt), "d MMM, HH:mm")}` : ""}
          {report.reviewNote ? <span className="italic"> — “{report.reviewNote}”</span> : null}
        </p>
      )}

      {report.status === "PENDING" && canReview && !mayReview && (
        <p className="mt-3 text-sm text-[color:var(--muted-foreground)]">This is your own report: the owner or another manager must check it.</p>
      )}

      {mayReview && !rejecting && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-primary flex items-center gap-2" disabled={busy} onClick={() => onReview(report, "APPROVE")}>
            <Check size={16} aria-hidden="true" /> Approve
          </button>
          <button type="button" className="btn-secondary flex items-center gap-2" disabled={busy} onClick={() => setRejecting(true)}>
            <X size={16} aria-hidden="true" /> Reject
          </button>
          {serious && (
            <p className="w-full text-xs text-red-700 dark:text-red-300">
              Look closely before approving: {flags.filter((f) => FLAG_INFO[f]?.serious).map((f) => FLAG_INFO[f].why.toLowerCase()).join(" ")}
            </p>
          )}
        </div>
      )}

      {mayReview && rejecting && (
        <form
          className="mt-4 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) onReview(report, "REJECT", note.trim());
          }}
        >
          <label htmlFor={`note-${report.id}`} className="block text-sm font-medium">
            Why are you rejecting it? The worker will see this.
          </label>
          <textarea
            id={`note-${report.id}`}
            className="input w-full"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. The photo is from last week's report"
            required
            autoFocus
          />
          <div className="flex gap-2">
            <button type="submit" className="btn-primary" disabled={busy || !note.trim()}>
              Reject report
            </button>
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRejecting(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </article>
  );
}

function MortalityPageContent() {
  const { data: session } = useSession();
  const { addNotification } = useNotification();
  const { currentFarm } = useFarm();

  const [farms, setFarms] = useState([]);
  const [activeFarm, setActiveFarm] = useState(null);
  const [records, setRecords] = useState([]);
  const [tab, setTab] = useState("PENDING");
  const [isLoading, setIsLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [photo, setPhoto] = useState(null);

  useEffect(() => {
    if (!session) return;
    (async () => {
      try {
        const res = await fetch("/api/user/farms");
        if (!res.ok) throw new Error("Could not load your farms");
        const list = await res.json();
        setFarms(list);
        // Start on the farm picked elsewhere in the app.
        setActiveFarm(list.find((f) => f.id === currentFarm?.id) ?? list[0] ?? null);
        if (list.length === 0) setIsLoading(false);
      } catch (e) {
        addNotification(e.message, "error");
        setIsLoading(false);
      }
    })();
  }, [session, addNotification]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (!activeFarm) return;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/farms/${activeFarm.id}/mortality-records?days=${DAYS}`);
      if (!res.ok) throw new Error("Could not load death reports");
      const list = await res.json();
      setRecords(list.sort((a, b) => new Date(b.date) - new Date(a.date)));
    } catch (e) {
      addNotification(e.message, "error");
    } finally {
      setIsLoading(false);
    }
  }, [activeFarm, addNotification]);

  useEffect(() => {
    load();
  }, [load]);

  const isAdmin = session?.user?.userType === "ADMIN";
  const role = activeFarm?.role;
  const canReview = isAdmin || role === "OWNER" || role === "MANAGER";
  const isOwner = isAdmin || role === "OWNER";
  const currentUserId = session?.user?.id;

  // Workers only see their own reports.
  const visible = canReview ? records : records.filter((r) => r.recordedById === currentUserId);
  const counts = useMemo(() => {
    const c = { PENDING: 0, APPROVED: 0, REJECTED: 0, ALL: visible.length };
    for (const r of visible) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [visible]);
  const shown = tab === "ALL" ? visible : visible.filter((r) => r.status === tab);
  const birds = (status) => visible.filter((r) => r.status === status).reduce((s, r) => s + r.quantity, 0);

  const review = async (report, decision, note) => {
    setBusyId(report.id);
    try {
      const res = await fetch(`/api/farms/${activeFarm.id}/mortality-records/${report.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, note: note ?? null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save your decision");
      setRecords((list) => list.map((r) => (r.id === report.id ? { ...r, ...data, flock: r.flock } : r)));
      addNotification(
        decision === "APPROVE"
          ? `Approved: ${report.quantity} ${report.quantity === 1 ? "bird" : "birds"} taken off ${report.flock?.name ?? "the flock"}.`
          : "Report rejected. The bird count was not changed.",
        "success",
      );
    } catch (e) {
      addNotification(e.message, "error");
      // Someone else may have reviewed it: show the current state.
      load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Dead birds</h1>
        <p className="text-sm text-[color:var(--muted-foreground)] mt-1">
          {canReview
            ? "Workers' reports wait here until you approve them. Only approved deaths come off the bird count."
            : "Your reports from the last 30 days and what happened to them."}
        </p>
      </div>

      {farms.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--border)] pb-2">
          <span className="font-medium mr-2">Farm:</span>
          {farms.map((farm) => (
            <button
              key={farm.id}
              className={`px-3 py-1.5 text-sm rounded-md flex items-center gap-2 ${
                activeFarm?.id === farm.id ? "bg-[color:var(--primary)] text-white" : "bg-[color:var(--card)] hover:bg-[color:var(--accent)]"
              }`}
              onClick={() => {
                setActiveFarm(farm);
                setTab("PENDING");
              }}
            >
              <Home size={16} aria-hidden="true" />
              {farm.name}
            </button>
          ))}
        </div>
      )}

      {!activeFarm && !isLoading ? (
        <div className="text-center p-8">
          <h2 className="text-xl font-semibold">No farm yet</h2>
          <p className="mt-2 text-[color:var(--muted-foreground)]">Join or create a farm to see death reports.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-[color:var(--card)] rounded-lg p-4">
              <p className="text-sm text-[color:var(--muted-foreground)]">Waiting for a decision</p>
              <p className="text-2xl font-bold text-amber-600">{counts.PENDING}</p>
              <p className="text-xs text-[color:var(--muted-foreground)]">{birds("PENDING")} birds, not yet off the count</p>
            </div>
            <div className="bg-[color:var(--card)] rounded-lg p-4">
              <p className="text-sm text-[color:var(--muted-foreground)]">Approved, last 30 days</p>
              <p className="text-2xl font-bold text-emerald-600">{birds("APPROVED")} birds</p>
              <p className="text-xs text-[color:var(--muted-foreground)]">in {counts.APPROVED} {counts.APPROVED === 1 ? "report" : "reports"}</p>
            </div>
            <div className="bg-[color:var(--card)] rounded-lg p-4">
              <p className="text-sm text-[color:var(--muted-foreground)]">Rejected, last 30 days</p>
              <p className="text-2xl font-bold">{counts.REJECTED}</p>
              <p className="text-xs text-[color:var(--muted-foreground)]">{birds("REJECTED")} birds not taken off</p>
            </div>
          </div>

          <div className="bg-[color:var(--card)] p-4 rounded-lg">
            <h2 className="font-semibold mb-2">Dead birds per day</h2>
            {isLoading ? <LoadingSpinner /> : <DeathsChart records={visible} />}
          </div>

          <div role="tablist" aria-label="Report status" className="flex flex-wrap gap-2">
            {TABS.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`px-3 py-1.5 rounded-full text-sm font-medium ${
                  tab === t.key ? "bg-[color:var(--primary)] text-white" : "bg-[color:var(--card)] hover:bg-[color:var(--accent)]"
                }`}
              >
                {t.label} <span className="opacity-75">({counts[t.key] ?? 0})</span>
              </button>
            ))}
          </div>

          {isLoading ? (
            <LoadingSpinner />
          ) : shown.length === 0 ? (
            <div className="bg-[color:var(--card)] rounded-lg p-8 text-center text-[color:var(--muted-foreground)]">
              {tab === "PENDING" ? (
                <>
                  <ShieldCheck className="mx-auto mb-2 text-emerald-600" aria-hidden="true" />
                  Nothing waiting. All reports have been checked.
                </>
              ) : (
                "No reports here in the last 30 days."
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {shown.map((r) => (
                <ReportCard
                  key={r.id}
                  report={r}
                  canReview={canReview}
                  isOwner={isOwner}
                  currentUserId={currentUserId}
                  busy={busyId === r.id}
                  onReview={review}
                  onOpenPhoto={setPhoto}
                />
              ))}
            </div>
          )}

          {!canReview && (
            <p className="flex items-center gap-2 text-sm text-[color:var(--muted-foreground)]">
              <Camera size={16} aria-hidden="true" /> Report dead birds from the phone app: it takes the photo with the live camera.
            </p>
          )}
        </>
      )}

      {photo && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Report photo"
          onClick={() => setPhoto(null)}
        >
          <div className="max-w-3xl w-full" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt="Report photo" className="w-full max-h-[80vh] object-contain rounded-lg" />
            <div className="mt-2 flex items-center justify-between text-white text-sm">
              <span>
                {photo.capturedAt ? `Taken ${format(new Date(photo.capturedAt), "d MMM yyyy, HH:mm")}` : ""}
                {photo.duplicateOfId ? " · looks the same as a photo from an earlier report" : ""}
              </span>
              <button type="button" className="btn-secondary" onClick={() => setPhoto(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function MortalityPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <MortalityPageContent />
    </Suspense>
  );
}
