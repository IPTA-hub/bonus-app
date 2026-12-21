"use client";

import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Cell,
} from "recharts";
import type { Submission } from "@/lib/db";

function formatPct(v: number | null): string {
  if (v === null || v === undefined) return "N/A";
  return `${(v * 100).toFixed(1)}%`;
}

function formatCurrency(v: number): string {
  return `$${v.toFixed(2)}`;
}

function getBarColor(rate: number): string {
  if (rate >= 1.0) return "#16a34a";
  if (rate >= 0.95) return "#22c55e";
  if (rate >= 0.9) return "#3b82f6";
  if (rate >= 0.85) return "#f59e0b";
  return "#ef4444";
}

interface WeeklyChartProps {
  data: Submission[];
}

export function WeeklyArrivalChart({ data }: WeeklyChartProps) {
  const chartData = data
    .filter((d) => d.arrival_rate !== null && d.scheduled > 0)
    .map((d) => ({
      week: new Date(d.week_start).toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
      }),
      rate: Number(d.arrival_rate),
      bonus: Number(d.bonus_amount),
    }));

  if (chartData.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-400">
        No data yet
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <LineChart data={chartData}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="week" tick={{ fontSize: 10 }} />
        <YAxis
          tickFormatter={(v) => `${(v * 100).toFixed(0)}%`}
          domain={[0, 1.3]}
          tick={{ fontSize: 10 }}
        />
        <Tooltip
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          formatter={(value: any) => [formatPct(Number(value)), "Arrival Rate"]}
        />
        <ReferenceLine y={0.85} stroke="#f59e0b" strokeDasharray="5 5" label={{ value: "85%", position: "right", fontSize: 9 }} />
        <ReferenceLine y={0.9} stroke="#3b82f6" strokeDasharray="5 5" label={{ value: "90%", position: "right", fontSize: 9 }} />
        <ReferenceLine y={1.0} stroke="#16a34a" strokeDasharray="5 5" label={{ value: "100%", position: "right", fontSize: 9 }} />
        <Line
          type="monotone"
          dataKey="rate"
          stroke="#4f46e5"
          strokeWidth={2.5}
          dot={{ r: 4, fill: "#4f46e5" }}
          activeDot={{ r: 6 }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

interface MonthlyData {
  month: string;
  avgRate: number;
  totalBonus: number;
  weeksWorked: number;
}

function aggregateMonthly(data: Submission[]): MonthlyData[] {
  const months: Record<string, { totalSeen: number; totalSched: number; bonus: number; weeks: number }> = {};

  for (const d of data) {
    if (!d.scheduled || d.scheduled === 0) continue; // skip full PTO/empty weeks
    const date = new Date(d.week_start);
    const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
    if (!months[key]) months[key] = { totalSeen: 0, totalSched: 0, bonus: 0, weeks: 0 };
    months[key].totalSeen += d.seen;
    months[key].totalSched += d.scheduled;
    months[key].bonus += (Number(d.bonus_amount) || 0) + (Number(d.eval_bonus) || 0);
    if (d.scheduled > 0) months[key].weeks++;
  }

  return Object.entries(months)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => {
      const [y, m] = key.split("-");
      const date = new Date(parseInt(y), parseInt(m) - 1);
      return {
        month: date.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
        avgRate: v.totalSched > 0 ? v.totalSeen / v.totalSched : 0,
        totalBonus: v.bonus,
        weeksWorked: v.weeks,
      };
    });
}

export function MonthlyArrivalChart({ data }: WeeklyChartProps) {
  const monthly = aggregateMonthly(data);

  if (monthly.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-400">
        No data yet
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={monthly}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="month" tick={{ fontSize: 10 }} />
        <YAxis
          tickFormatter={(v) => `${(v * 100).toFixed(0)}%`}
          domain={[0, 1.3]}
          tick={{ fontSize: 10 }}
        />
        <Tooltip
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          formatter={(value: any, name: any) => {
            if (name === "avgRate") return [formatPct(Number(value)), "Avg Arrival Rate"];
            return [value, name];
          }}
        />
        <ReferenceLine y={0.85} stroke="#f59e0b" strokeDasharray="5 5" />
        <ReferenceLine y={0.9} stroke="#3b82f6" strokeDasharray="5 5" />
        <Bar dataKey="avgRate" radius={[4, 4, 0, 0]}>
          {monthly.map((entry, i) => (
            <Cell key={i} fill={getBarColor(entry.avgRate)} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MonthlyBonusChart({ data }: WeeklyChartProps) {
  const monthly = aggregateMonthly(data);

  if (monthly.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-400">
        No data yet
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart data={monthly}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="month" tick={{ fontSize: 10 }} />
        <YAxis tickFormatter={(v) => `$${v}`} tick={{ fontSize: 10 }} />
        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
        <Tooltip formatter={(value: any) => [formatCurrency(Number(value)), "Total Bonus"]} />
        <Bar dataKey="totalBonus" fill="#4f46e5" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function WeeklyUtilizationChart({ data }: WeeklyChartProps) {
  const chartData = data
    .filter((d) => d.utilization_rate !== null && d.utilization_rate !== undefined && d.scheduled > 0)
    .map((d) => ({
      week: new Date(d.week_start).toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
      }),
      rate: Number(d.utilization_rate),
      available: d.available,
      scheduled: d.scheduled,
    }));

  if (chartData.length === 0) {
    return (
      <div className="h-64 flex items-center justify-center text-gray-400">
        No utilization data yet
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <LineChart data={chartData}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
        <XAxis dataKey="week" tick={{ fontSize: 10 }} />
        <YAxis
          tickFormatter={(v) => `${(v * 100).toFixed(0)}%`}
          domain={[0, 1.2]}
          tick={{ fontSize: 10 }}
        />
        <Tooltip
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          formatter={(value: any, name: any) => {
            if (name === "rate") return [formatPct(Number(value)), "Utilization"];
            return [value, name];
          }}
        />
        <ReferenceLine y={1.0} stroke="#16a34a" strokeDasharray="5 5" label={{ value: "100%", position: "right", fontSize: 9 }} />
        <Line
          type="monotone"
          dataKey="rate"
          stroke="#8b5cf6"
          strokeWidth={2.5}
          dot={{ r: 4, fill: "#8b5cf6" }}
          activeDot={{ r: 6 }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function YearlySummary({ data, role, bonusTotal }: WeeklyChartProps & { role?: string; bonusTotal?: number }) {
  const nonPto = data.filter((d) => d.scheduled > 0); // PTO weeks with visits count
  const totalSched = nonPto.reduce((s, d) => s + d.scheduled, 0);
  const totalSeen = nonPto.reduce((s, d) => s + d.seen, 0);
  const totalAvail = nonPto.reduce((s, d) => s + (d.available || 0), 0);
  const totalBonus = bonusTotal ?? data.reduce((s, d) => s + (Number(d.bonus_amount) || 0) + (Number(d.eval_bonus) || 0), 0);
  const totalEvals = data.reduce((s, d) => s + (d.evals_completed || 0), 0);
  const totalDevCodeEvals = data.reduce((s, d) => s + (d.evals_with_dev_codes || 0), 0);
  const avgRate = totalSched > 0 ? totalSeen / totalSched : null;
  const avgUtilization = totalAvail > 0 ? totalSched / totalAvail : null;
  const showEvals = role === "OTR" || role === "SLP";
  // These teams never enter scheduled visits, so every submitted week counts as worked
  const noPatientData = ["PCC", "PCC-Asst", "Equine", "Marketing"].includes(role ?? "");
  const weeksWorked = noPatientData ? data.length : nonPto.length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-4 text-center shadow">
          <p className="text-sm text-gray-500">YTD Utilization</p>
          <p className="text-2xl font-bold text-purple-600">{formatPct(avgUtilization)}</p>
        </div>
        <div className="bg-white rounded-xl p-4 text-center shadow">
          <p className="text-sm text-gray-500">YTD Arrival Rate</p>
          <p className="text-2xl font-bold text-gray-900">{formatPct(avgRate)}</p>
        </div>
        <div className="bg-white rounded-xl p-4 text-center shadow">
          <p className="text-sm text-gray-500">YTD Total Bonus</p>
          <p className="text-2xl font-bold text-green-600">{formatCurrency(totalBonus)}</p>
        </div>
        <div className="bg-white rounded-xl p-4 text-center shadow">
          <p className="text-sm text-gray-500">Weeks Worked</p>
          <p className="text-2xl font-bold text-gray-900">{weeksWorked}</p>
        </div>
      </div>
      {showEvals && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-xl p-4 text-center shadow">
            <p className="text-sm text-gray-500">YTD Evals</p>
            <p className="text-2xl font-bold text-indigo-600">{totalEvals}</p>
          </div>
          {role === "OTR" && (
            <div className="bg-white rounded-xl p-4 text-center shadow">
              <p className="text-sm text-gray-500">w/ Dev Codes</p>
              <p className="text-2xl font-bold text-indigo-600">{totalDevCodeEvals}</p>
            </div>
          )}
          <div className="bg-white rounded-xl p-4 text-center shadow">
            <p className="text-sm text-gray-500">YTD Eval Bonus</p>
            <p className="text-2xl font-bold text-green-600">
              {formatCurrency(data.reduce((s, d) => s + (Number(d.eval_bonus) || 0), 0))}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
