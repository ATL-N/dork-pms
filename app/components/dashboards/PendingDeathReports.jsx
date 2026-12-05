// app/components/dashboards/PendingDeathReports.jsx
// Owner / manager dashboard: workers' death reports waiting for a decision.
"use client";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Clock, ChevronRight, AlertTriangle } from "lucide-react";
import { useFarm } from "@/app/context/FarmContext";

// Warnings that mean "look closely" (see app/production/mortality/page.jsx).
const SERIOUS = ["DUPLICATE_PHOTO", "REPEATED_PHOTO", "AWAY_FROM_FARM", "NO_PHOTO"];

export default function PendingDeathReports() {
  const { currentFarm } = useFarm();
  const [reports, setReports] = useState([]);

  useEffect(() => {
    if (!currentFarm?.id) return;
    let cancelled = false;
    fetch(`/api/farms/${currentFarm.id}/mortality-records?status=PENDING`)
      .then((res) => (res.ok ? res.json() : []))
      .then((list) => !cancelled && setReports(Array.isArray(list) ? list : []))
      .catch(() => !cancelled && setReports([]));
    return () => {
      cancelled = true;
    };
  }, [currentFarm?.id]);

  if (reports.length === 0) return null;
  const birds = reports.reduce((s, r) => s + r.quantity, 0);
  const warned = reports.filter((r) => (r.flags ?? []).some((f) => SERIOUS.includes(f))).length;

  return (
    <Link
      href="/production/mortality"
      className="flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-800 p-4 hover:bg-amber-100 dark:hover:bg-amber-900/30"
    >
      <Clock className="text-amber-600 shrink-0" aria-hidden="true" />
      <div className="flex-1">
        <p className="font-semibold">
          {reports.length} death {reports.length === 1 ? "report" : "reports"} waiting for you ({birds} {birds === 1 ? "bird" : "birds"})
        </p>
        <p className="text-sm text-[color:var(--muted-foreground)]">
          These birds stay on the count until you approve.
          {warned > 0 && (
            <span className="inline-flex items-center gap-1 ml-1 text-red-700 dark:text-red-300 font-medium">
              <AlertTriangle size={14} aria-hidden="true" /> {warned} with a warning.
            </span>
          )}
        </p>
      </div>
      <ChevronRight aria-hidden="true" />
    </Link>
  );
}
