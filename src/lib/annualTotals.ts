import type { Submission } from "@/lib/db";
import { mondayOf } from "@/lib/weeks";
import { locationWeeklyTotals, type LocationWeekTotal } from "@/lib/locationTotals";
import { calculateCompanyProductivityBonus, calculatePatientArrivalBonus, CD_ANNUAL_CAP } from "@/lib/bonus";

// A week belongs to the calendar year its Monday falls in
export const yearOf = (weekStart: string) => mondayOf(weekStart).slice(0, 4);

export interface AnnualPerson {
  slug: string;
  name: string;
  role: string;
  isClinicalDirector?: boolean;
  directorLocation?: string;
  workLocations?: string[];
}

export interface AnnualRow {
  slug: string;
  name: string;
  role: string;
  weeks: number;
  scheduled: number;
  seen: number;
  evals: number;
  bonus: number;
  capped: boolean; // clinical director who reached the annual cap
}

// Everyone's totals for one calendar year. `data` must already be folded into Monday weeks.
// Bonuses follow the same rules as each person's Weekly History, plus the clinical
// directors' team bonus and annual cap from the Clinical Directors tab.
export function annualTotals(
  data: Submission[],
  roster: AnnualPerson[],
  year: string,
  teamWeeks: (person: AnnualPerson) => { weekStart: string; teamBonus: number }[]
): AnnualRow[] {
  // Clinic-wide seen / scheduled per week, for the company productivity bonus
  const clinic = new Map<string, { scheduled: number; seen: number }>();
  for (const s of data) {
    if (!(s.scheduled > 0)) continue;
    const week = mondayOf(s.week_start);
    const total = clinic.get(week) ?? { scheduled: 0, seen: 0 };
    total.scheduled += s.scheduled;
    total.seen += s.seen;
    clinic.set(week, total);
  }

  const locationCache = new Map<string, LocationWeekTotal[]>();
  const arrivalsBonus = (location: string, week: string) => {
    let totals = locationCache.get(location);
    if (!totals) {
      totals = locationWeeklyTotals(data, location);
      locationCache.set(location, totals);
    }
    const t = totals.find((w) => w.week_start === week);
    return t && t.scheduled > 0 ? calculatePatientArrivalBonus(t.seen / t.scheduled, t.scheduled) : 0;
  };

  return roster.map((p) => {
    const isDirector = p.role === "Director";
    const isCD = !!p.isClinicalDirector;
    const subs = data.filter((s) => s.therapist_slug === p.slug && yearOf(s.week_start) === year);
    const adjusted = new Set<string>(); // weeks holding a manually entered "bonus paid"
    let bonus = 0;

    for (const s of subs) {
      const week = mondayOf(s.week_start);
      // A manual amount is what was actually paid, so nothing is added on top of it
      if (s.bonus_paid !== null && s.bonus_paid !== undefined) {
        adjusted.add(week);
        bonus += Number(s.bonus_paid) || 0;
        continue;
      }
      bonus += (Number(s.bonus_amount) || 0) + (Number(s.recruitment_bonus) || 0);
      if (!isCD && !isDirector) bonus += Number(s.eval_bonus) || 0;
      if (isDirector && s.scheduled > 0) {
        const c = clinic.get(week);
        if (c) bonus += calculateCompanyProductivityBonus(c.seen / c.scheduled);
      }
      if (p.role === "PCC") {
        bonus += arrivalsBonus(p.directorLocation || p.workLocations?.[0] || "Greeley", week);
      }
      if (p.role === "Equine" && p.directorLocation) {
        bonus += arrivalsBonus("Farm", week);
      }
    }

    let capped = false;
    if (isCD) {
      for (const w of teamWeeks(p)) {
        if (yearOf(w.weekStart) === year && !adjusted.has(mondayOf(w.weekStart))) bonus += w.teamBonus;
      }
      capped = bonus >= CD_ANNUAL_CAP;
      bonus = Math.min(bonus, CD_ANNUAL_CAP);
    }

    return {
      slug: p.slug,
      name: p.name,
      role: p.role,
      weeks: subs.length,
      scheduled: subs.reduce((a, s) => a + (Number(s.scheduled) || 0), 0),
      seen: subs.reduce((a, s) => a + (Number(s.seen) || 0), 0),
      evals: subs.reduce((a, s) => a + (Number(s.evals_completed) || 0), 0),
      bonus,
      capped,
    };
  }).filter((r) => r.weeks > 0 || r.bonus > 0);
}
