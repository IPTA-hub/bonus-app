// Session lengths, billable time, evaluations and extra-time visit credit.
//
// Therapists enter how many sessions of each length they saw, plus how many evaluations and
// how many developmental testing visits. From that we work out:
//   billable minutes = sum of (count x length); evals and testing have no set length, so
//                      they are not part of billable time
//   seen visits (what the bonus uses) = sessions + extra-time visits + evals + testing
// Each evaluation and each developmental testing visit is one seen visit, and they also
// feed the eval bonus (see the submit API).
// Extra-time rule: every 30 minutes of pooled time beyond the standard session length in
// the week is one more seen visit.
//
// Pure functions: used by the submit form (live preview), the submit API (authoritative
// recalculation) and the reports.

export const SESSION_LENGTHS = [30, 40, 60, 75] as const;
export type SessionLength = (typeof SESSION_LENGTHS)[number];

export const EXTRA_BLOCK_MINUTES = 30;

// Standard session lengths by role. A session is "standard" at these lengths; only time
// beyond the longest standard length it reaches counts as extra. OT/COTA/SLP standard is
// 40 minutes. Music Therapy standard is 40 or 60.
const STANDARD_LENGTHS: Record<string, number[]> = {
  OTR: [40],
  COTA: [40],
  SLP: [40],
  MT: [40, 60],
};

export function usesSessionMix(role: string): boolean {
  return role in STANDARD_LENGTHS;
}

export function standardNote(role: string): string {
  return role === "MT"
    ? "40 and 60 minutes are standard sessions; time beyond that counts as extra, and every 30 extra minutes in the week is one more seen visit."
    : "40 minutes is the standard session; time beyond that counts as extra, and every 30 extra minutes in the week is one more seen visit.";
}

export interface SessionResult {
  sessionCount: number;
  billableMinutes: number;
  extraMinutes: number; // pooled minutes beyond the standard session length
  extraVisits: number; // whole 30-minute blocks of extra time
  evals: number; // evaluations, one visit each
  devTests: number; // developmental testing, one visit each
  visits: number; // seen visits = sessions + extraVisits + evals + devTests
}

// Extra minutes a single session of this length contributes (beyond the standard)
function extraFor(role: string, length: number): number {
  const standards = (STANDARD_LENGTHS[role] || [40]).filter((s) => s <= length);
  if (standards.length === 0) return 0;
  return length - Math.max(...standards);
}

export function computeSessionResult(
  role: string,
  sessions: Partial<Record<string, number>>,
  evals = 0,
  devTests = 0
): SessionResult {
  let sessionCount = 0;
  let billableMinutes = 0;
  let extraMinutes = 0;
  for (const length of SESSION_LENGTHS) {
    const n = Math.max(0, Math.floor(Number(sessions[String(length)]) || 0));
    sessionCount += n;
    billableMinutes += n * length;
    extraMinutes += n * extraFor(role, length);
  }
  const extraVisits = Math.floor(extraMinutes / EXTRA_BLOCK_MINUTES);
  const evalCount = Math.max(0, Math.floor(Number(evals) || 0));
  const devTestCount = Math.max(0, Math.floor(Number(devTests) || 0));
  return {
    sessionCount,
    billableMinutes,
    extraMinutes,
    extraVisits,
    evals: evalCount,
    devTests: devTestCount,
    visits: sessionCount + extraVisits + evalCount + devTestCount,
  };
}

// What we keep per location in a submission's location_data
export interface LocationSessionData {
  sessions?: Record<string, number>;
  evals?: number;
  dev_tests?: number;
  billable_min?: number;
  extra_visits?: number;
}

function parseLocationData(raw: string | null | undefined): Record<string, LocationSessionData> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// Total billable minutes for a submission, or null if the week was entered without session
// lengths (older weeks, or visits entered directly)
export function billableMinutesOf(locationData: string | null | undefined): number | null {
  const data = parseLocationData(locationData);
  if (!data) return null;
  let total = 0;
  let found = false;
  for (const loc of Object.values(data)) {
    if (loc && typeof loc.billable_min === "number") {
      total += loc.billable_min;
      found = true;
    }
  }
  return found ? total : null;
}

// Visits credited from extra time for a submission, or null if there are no session lengths
export function extraVisitsOf(locationData: string | null | undefined): number | null {
  const data = parseLocationData(locationData);
  if (!data) return null;
  let total = 0;
  let found = false;
  for (const loc of Object.values(data)) {
    if (loc && typeof loc.extra_visits === "number") {
      total += loc.extra_visits;
      found = true;
    }
  }
  return found ? total : null;
}

// Evaluations and developmental testing visits added up across locations, or null if the
// week has no session-length entry
export function evalCountsOf(locationData: string | null | undefined): { evals: number; devTests: number } | null {
  const data = parseLocationData(locationData);
  if (!data) return null;
  let evals = 0;
  let devTests = 0;
  let found = false;
  for (const loc of Object.values(data)) {
    if (loc && loc.sessions && typeof loc.sessions === "object") {
      found = true;
      evals += Number(loc.evals) || 0;
      devTests += Number(loc.dev_tests) || 0;
    }
  }
  return found ? { evals, devTests } : null;
}

// Sessions by length (e.g. { "40": 12, "60": 3 }) added up across locations, or null if the
// week has no session lengths
export function sessionCountsOf(locationData: string | null | undefined): Record<string, number> | null {
  const data = parseLocationData(locationData);
  if (!data) return null;
  const totals: Record<string, number> = {};
  let found = false;
  for (const loc of Object.values(data)) {
    if (loc && loc.sessions && typeof loc.sessions === "object") {
      found = true;
      for (const [length, n] of Object.entries(loc.sessions)) {
        totals[length] = (totals[length] || 0) + (Number(n) || 0);
      }
    }
  }
  return found ? totals : null;
}

// Trial: session-length entry is switched on for these staff plus all directors (clinical
// directors and anyone with director access). The value is which rule set applies to the
// named staff (OT-style, 40-minute standard). Set TRIAL_ONLY to false to switch it on for
// every OT, COTA, SLP and Music Therapy therapist.
const TRIAL_ONLY = true;
const TRIAL_STAFF: Record<string, string> = {
  "taneal-behm": "OTR",
  "nicole-summerson": "OTR",
};

// The rule set to use for this person, or null when session-length entry is off for them
export function sessionRoleFor(t: {
  slug: string;
  role: string;
  isClinicalDirector?: boolean;
  hasDirectorAccess?: boolean;
}): string | null {
  if (TRIAL_ONLY) {
    if (TRIAL_STAFF[t.slug]) return TRIAL_STAFF[t.slug];
    // Directors use their own discipline's rules (Anna Hume: Music Therapy)
    if (t.isClinicalDirector || t.hasDirectorAccess) return usesSessionMix(t.role) ? t.role : "OTR";
    return null;
  }
  return usesSessionMix(t.role) ? t.role : null;
}
