// Session lengths, billable time, evaluations and visit credit.
//
// Therapists enter how many sessions of each length they saw, plus how many evaluations and
// how many developmental testing visits. From that we work out:
//   billable minutes = sum of (count x length); evals and testing have no set length, so
//                      they are not part of billable time
//   seen visits (what the bonus uses) = visit credit for each session + evals + testing
// Visit credit by session length: 30 and 40 minutes = 1 visit, 60 minutes = 1.5 visits,
// 75 minutes = 2 visits. Music Therapy's standard sessions are 40 and 60 minutes, so a
// 60-minute music session is 1 visit.
// Each evaluation and each developmental testing visit is one seen visit, and they also
// feed the eval bonus (see the submit API).
//
// Pure functions: used by the submit form (live preview), the submit API (authoritative
// recalculation) and the reports.

export const SESSION_LENGTHS = [30, 40, 60, 75] as const;
export type SessionLength = (typeof SESSION_LENGTHS)[number];

const VISIT_WEIGHT: Record<number, number> = { 30: 1, 40: 1, 60: 1.5, 75: 2 };
const MT_VISIT_WEIGHT: Record<number, number> = { 30: 1, 40: 1, 60: 1, 75: 2 };

// Roles that use session-length entry
const SESSION_ROLES = new Set(["OTR", "COTA", "SLP", "MT"]);

export function usesSessionMix(role: string): boolean {
  return SESSION_ROLES.has(role);
}

// Developmental codes only apply to OT staff. SLP and Music Therapy have no developmental
// testing, so any value sent for them is ignored.
export function usesDevCodes(role: string): boolean {
  return role === "OTR" || role === "COTA";
}

// Music Therapy has no evals. They track new patients instead (tracking only: it adds no
// visits, since the new patient's sessions are already entered by length).
export function usesEvals(role: string): boolean {
  return role !== "MT";
}

export function tracksNewPatients(role: string): boolean {
  return role === "MT";
}

// Visits credited for one session of this length
export function visitWeight(role: string, length: number): number {
  return (role === "MT" ? MT_VISIT_WEIGHT : VISIT_WEIGHT)[length] ?? 1;
}

export function creditNote(role: string): string {
  return role === "MT"
    ? "Visit credit: 30, 40 and 60 minutes = 1 visit each; 75 minutes = 2 visits."
    : "Visit credit: 30 and 40 minutes = 1 visit; 60 minutes = 1.5 visits; 75 minutes = 2 visits.";
}

export interface SessionResult {
  sessionCount: number;
  billableMinutes: number;
  extraVisits: number; // credit beyond one visit per session (60 min = 0.5, 75 min = 1)
  evals: number; // evaluations, one visit each
  devTests: number; // developmental testing, one visit each
  newPatients: number; // new patients (Music Therapy), tracking only, no visit credit
  visits: number; // seen visits = session credit + evals + devTests
}

const round2 = (n: number) => Math.round(n * 100) / 100;
// Seen visits are stored to one decimal place, so visit totals are rounded the same way here
const round1 = (n: number) => Math.round(n * 10) / 10;

export function computeSessionResult(
  role: string,
  sessions: Partial<Record<string, number>>,
  evals = 0,
  devTests = 0,
  newPatients = 0
): SessionResult {
  let sessionCount = 0;
  let billableMinutes = 0;
  let sessionVisits = 0;
  for (const length of SESSION_LENGTHS) {
    // Counts can be decimals (e.g. 1.5 for a group with an extra patient)
    const n = Math.max(0, round2(Number(sessions[String(length)]) || 0));
    sessionCount += n;
    billableMinutes += n * length;
    sessionVisits += n * visitWeight(role, length);
  }
  const evalCount = usesEvals(role) ? Math.max(0, Math.floor(Number(evals) || 0)) : 0;
  const devTestCount = usesDevCodes(role) ? Math.max(0, Math.floor(Number(devTests) || 0)) : 0;
  return {
    sessionCount: round2(sessionCount),
    billableMinutes: round2(billableMinutes),
    extraVisits: round1(sessionVisits - sessionCount),
    evals: evalCount,
    devTests: devTestCount,
    newPatients: tracksNewPatients(role) ? Math.max(0, Math.floor(Number(newPatients) || 0)) : 0,
    visits: round1(sessionVisits + evalCount + devTestCount),
  };
}

// What we keep per location in a submission's location_data
export interface LocationSessionData {
  sessions?: Record<string, number>;
  evals?: number;
  dev_tests?: number;
  new_patients?: number;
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

// New patients (Music Therapy tracking) added up across locations, or null if the week has no
// session-length entry
export function newPatientsOf(locationData: string | null | undefined): number | null {
  const data = parseLocationData(locationData);
  if (!data) return null;
  let total = 0;
  let found = false;
  for (const loc of Object.values(data)) {
    if (loc && loc.sessions && typeof loc.sessions === "object") {
      found = true;
      total += Number(loc.new_patients) || 0;
    }
  }
  return found ? total : null;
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
