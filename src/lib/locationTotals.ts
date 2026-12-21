import type { Submission } from "@/lib/db";
import { consolidateWeeks, mondayOf } from "@/lib/weeks";

// Weekly scheduled / seen totals for one location, used for the Patient Arrivals bonus.
// Totals only: nothing here identifies who the visits belong to.
export interface LocationWeekTotal {
  week_start: string; // Monday, YYYY-MM-DD
  location: string;
  scheduled: number;
  seen: number;
}

// One submission's share of a location's visits, or null if it has none there
function locationShare(s: Submission, location: string): { scheduled: number; seen: number } | null {
  if (s.location_data) {
    try {
      const locData = JSON.parse(s.location_data);
      if (locData[location]) {
        return {
          scheduled: Number(locData[location].scheduled) || 0,
          seen: Number(locData[location].seen) || 0,
        };
      }
    } catch { /* fall back to an even split */ }
  }
  // No per-location numbers: split evenly across the locations on the submission
  const locs = s.locations ? s.locations.split(",").filter(Boolean) : [];
  if (locs.length > 0 && !locs.includes(location)) return null;
  const divisor = Math.max(locs.length, 1);
  return { scheduled: s.scheduled / divisor, seen: s.seen / divisor };
}

export function locationWeeklyTotals(submissions: Submission[], location: string): LocationWeekTotal[] {
  const weeks = new Map<string, LocationWeekTotal>();
  // Rows dated mid-week count toward their Monday week
  for (const s of consolidateWeeks(submissions)) {
    if (!(s.scheduled > 0)) continue;
    const share = locationShare(s, location);
    if (!share) continue;
    const week = mondayOf(s.week_start);
    const total = weeks.get(week) ?? { week_start: week, location, scheduled: 0, seen: 0 };
    total.scheduled += share.scheduled;
    total.seen += share.seen;
    weeks.set(week, total);
  }
  return Array.from(weeks.values());
}
