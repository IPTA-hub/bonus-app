"use client";

import { useState } from "react";
import Link from "next/link";
import type { Submission } from "@/lib/db";
import { annualTotals, yearOf, type AnnualPerson } from "@/lib/annualTotals";
import { calculateSLPWeeklyTeamData, calculateWeeklyTeamData } from "./ClinicalDirectorDashboard";
import { compareByLastName } from "@/lib/sortStaff";

const money = (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" });
const count = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
const rate = (seen: number, scheduled: number) => (scheduled > 0 ? `${((seen / scheduled) * 100).toFixed(1)}%` : "-");

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function AnnualTotalsView({ data, roster }: { data: Submission[]; roster: AnnualPerson[] }) {
  const years = Array.from(new Set(data.map((s) => yearOf(s.week_start)))).sort().reverse();
  const [picked, setPicked] = useState("");
  const year = picked || years[0] || String(new Date().getFullYear());

  const rows = annualTotals(data, roster, year, (p) => {
    if (!p.directorLocation) return [];
    return p.directorLocation === "SLP"
      ? calculateSLPWeeklyTeamData(data, roster)
      : calculateWeeklyTeamData(data, p.directorLocation);
  }).sort(compareByLastName);

  const totalSeen = rows.reduce((a, r) => a + r.seen, 0);
  const totalScheduled = rows.reduce((a, r) => a + r.scheduled, 0);
  const totalEvals = rows.reduce((a, r) => a + r.evals, 0);
  const totalBonus = rows.reduce((a, r) => a + r.bonus, 0);

  function downloadCsv() {
    const lines = [
      ["Name", "Role", "Weeks submitted", "Visits seen", "Arrival rate", "Evals", `Total bonus ${year}`],
      ...rows.map((r) => [r.name, r.role, r.weeks, r.seen, rate(r.seen, r.scheduled), r.evals, r.bonus.toFixed(2)]),
      ["Clinic total", "", "", totalSeen, rate(totalSeen, totalScheduled), totalEvals, totalBonus.toFixed(2)],
    ];
    const blob = new Blob([lines.map((l) => l.map(csvCell).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `annual-totals-${year}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="bg-white rounded-xl shadow overflow-hidden">
      <div className="p-4 md:p-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Annual Totals</h3>
          <p className="text-xs text-gray-500">
            Calendar year, by each week&apos;s start date. The period filter above does not apply here.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            aria-label="Year"
            value={year}
            onChange={(e) => setPicked(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm min-h-[44px] focus:ring-2 focus:ring-ipta-teal focus:border-ipta-teal"
          >
            {(years.length ? years : [year]).map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <button
            onClick={downloadCsv}
            disabled={rows.length === 0}
            className="px-4 py-2 text-sm font-medium text-ipta-teal bg-ipta-teal-50 border border-ipta-teal-100 rounded-lg hover:bg-ipta-teal-100 disabled:opacity-50 min-h-[44px]"
          >
            Download CSV
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-gray-500">No submissions for {year} yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-left">
                {["Name", "Role", "Weeks", "Visits Seen", "Arrival Rate", "Evals", "Total Bonus"].map((h) => (
                  <th key={h} className="px-4 py-3 font-medium text-gray-500 whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.slug} className="hover:bg-gray-50">
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Link href={`/dashboard/${r.slug}`} className="text-ipta-teal hover:text-ipta-teal-light font-medium">
                      {r.name}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{r.role}</td>
                  <td className="px-4 py-3">{r.weeks}</td>
                  <td className="px-4 py-3">{r.seen > 0 ? count(r.seen) : "-"}</td>
                  <td className="px-4 py-3">{rate(r.seen, r.scheduled)}</td>
                  <td className="px-4 py-3">{r.evals > 0 ? r.evals : "-"}</td>
                  <td className="px-4 py-3 font-medium text-green-700 whitespace-nowrap">
                    {money(r.bonus)}
                    {r.capped && <span className="ml-1 text-xs text-amber-600">(capped)</span>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-gray-50 font-semibold text-gray-900">
                <td className="px-4 py-3" colSpan={3}>Clinic total</td>
                <td className="px-4 py-3">{count(totalSeen)}</td>
                <td className="px-4 py-3">{rate(totalSeen, totalScheduled)}</td>
                <td className="px-4 py-3">{totalEvals}</td>
                <td className="px-4 py-3 whitespace-nowrap">{money(totalBonus)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
