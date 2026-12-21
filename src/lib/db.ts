import { neon } from "@neondatabase/serverless";

export function getDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL environment variable is not set");
  return neon(url);
}

// Run migrations exactly once per server process; subsequent calls are instant no-ops.
let initDbPromise: Promise<void> | null = null;

export function initDb(): Promise<void> {
  if (!initDbPromise) {
    initDbPromise = _runMigrations().catch((err) => {
      // Reset so the next request retries (e.g. transient cold-start failure)
      initDbPromise = null;
      throw err;
    });
  }
  return initDbPromise;
}

async function _runMigrations() {
  const sql = getDb();
  await sql`
    CREATE TABLE IF NOT EXISTS submissions (
      id SERIAL PRIMARY KEY,
      therapist_slug VARCHAR(100) NOT NULL,
      week_start DATE NOT NULL,
      available INTEGER NOT NULL DEFAULT 0,
      scheduled DECIMAL(8,1) NOT NULL,
      seen DECIMAL(8,1) NOT NULL,
      is_pto BOOLEAN NOT NULL DEFAULT FALSE,
      notes TEXT DEFAULT '',
      arrival_rate DECIMAL(6,4),
      utilization_rate DECIMAL(6,4),
      bonus_amount DECIMAL(8,2),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(therapist_slug, week_start)
    )
  `;
  // Add columns for existing databases that don't have them yet
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS available INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS utilization_rate DECIMAL(6,4)`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS evals_completed INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS evals_with_dev_codes INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS eval_bonus DECIMAL(8,2) NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS locations TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS location_data TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS recruitment_hires INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS recruitment_events INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS recruitment_bonus DECIMAL(8,2) NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS role_bonus_data TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS pto_caseload_full BOOLEAN`;
  // Hours worked on a PTO week (full-time staff can bonus at 20+ hours)
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS hours_worked DECIMAL(5,2)`;
  // Manual "bonus paid" for a week (what actually went on the check). Kept in its own columns
  // so re-submitting or recalculating a week never overwrites it.
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bonus_paid DECIMAL(8,2)`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bonus_paid_note TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bonus_paid_by VARCHAR(200)`;
  await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bonus_paid_at TIMESTAMP`;
  await sql`
    CREATE TABLE IF NOT EXISTS bonus_adjustment_log (
      id SERIAL PRIMARY KEY,
      therapist_slug VARCHAR(100) NOT NULL,
      week_start DATE NOT NULL,
      previous_paid DECIMAL(8,2),
      new_paid DECIMAL(8,2),
      calculated_total DECIMAL(8,2),
      note TEXT NOT NULL DEFAULT '',
      changed_by VARCHAR(200),
      changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  // Allow decimal values (e.g. 0.5) for scheduled and seen columns
  await sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'submissions' AND column_name = 'scheduled' AND data_type = 'integer'
      ) THEN
        ALTER TABLE submissions ALTER COLUMN scheduled TYPE DECIMAL(8,1) USING scheduled::DECIMAL(8,1);
        ALTER TABLE submissions ALTER COLUMN seen TYPE DECIMAL(8,1) USING seen::DECIMAL(8,1);
      END IF;
    END $$
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(100) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      therapist_slug VARCHAR(100),
      role VARCHAR(20) NOT NULL DEFAULT 'therapist',
      name VARCHAR(200) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE`;
  await sql`
    CREATE TABLE IF NOT EXISTS custom_staff (
      id SERIAL PRIMARY KEY,
      slug VARCHAR(100) UNIQUE NOT NULL,
      name VARCHAR(200) NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'OTR',
      hours_per_week DECIMAL(5,2) NOT NULL DEFAULT 40,
      expected_visits INTEGER NOT NULL DEFAULT 0,
      is_clinical_director BOOLEAN NOT NULL DEFAULT FALSE,
      director_location VARCHAR(100),
      hire_date DATE,
      work_locations TEXT NOT NULL DEFAULT '',
      email VARCHAR(200),
      no_bonus BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`ALTER TABLE custom_staff ADD COLUMN IF NOT EXISTS admin_time_note TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE custom_staff ADD COLUMN IF NOT EXISTS additional_roles_note TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE custom_staff ADD COLUMN IF NOT EXISTS reports_to VARCHAR(100) NOT NULL DEFAULT ''`;
  // Overrides table — stores hours changes for any staff (hardcoded or custom)
  await sql`
    CREATE TABLE IF NOT EXISTS staff_hours_overrides (
      slug VARCHAR(100) PRIMARY KEY,
      hours_per_week DECIMAL(5,2) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  // Overrides table — admin-set available appointment slots per therapist per week
  await sql`
    CREATE TABLE IF NOT EXISTS staff_available_overrides (
      slug VARCHAR(100) PRIMARY KEY,
      available_slots INTEGER NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  // Overrides table — admin-set work locations and no-bonus flag for hardcoded staff
  await sql`
    CREATE TABLE IF NOT EXISTS staff_settings_overrides (
      slug VARCHAR(100) PRIMARY KEY,
      work_locations TEXT NOT NULL DEFAULT '',
      no_bonus BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`ALTER TABLE staff_settings_overrides ADD COLUMN IF NOT EXISTS admin_time_note TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE staff_settings_overrides ADD COLUMN IF NOT EXISTS additional_roles_note TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE staff_settings_overrides ADD COLUMN IF NOT EXISTS reports_to VARCHAR(100) NOT NULL DEFAULT ''`;
  // Ensure director-level staff have the correct user role.
  // createUserIfNotExists uses ON CONFLICT DO NOTHING, so accounts created before
  // the director role was introduced may still have role='therapist'.
  await sql`
    UPDATE users
    SET role = 'director'
    WHERE username IN (
      'nicole.summerson', 'marley.higgins', 'stephanie.voorhes',
      'katie.kiblen', 'kristina.ihrig', 'amy.mulligan'
    )
    AND role = 'therapist'
  `;
}

export interface User {
  id: number;
  username: string;
  password_hash: string;
  therapist_slug: string | null;
  role: string;
  name: string;
}

export async function getUserByUsername(username: string): Promise<User | null> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM users WHERE username = ${username.toLowerCase()} LIMIT 1
  `;
  return rows.length > 0 ? (rows[0] as unknown as User) : null;
}

export async function createUser(data: {
  username: string;
  password_hash: string;
  therapist_slug: string | null;
  role: string;
  name: string;
}) {
  const sql = getDb();
  await sql`
    INSERT INTO users (username, password_hash, therapist_slug, role, name)
    VALUES (${data.username.toLowerCase()}, ${data.password_hash}, ${data.therapist_slug}, ${data.role}, ${data.name})
    ON CONFLICT (username) DO UPDATE SET
      password_hash = EXCLUDED.password_hash,
      therapist_slug = EXCLUDED.therapist_slug,
      role = EXCLUDED.role,
      name = EXCLUDED.name
  `;
}

export async function initPasswordResetTable() {
  const sql = getDb();
  await sql`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      username VARCHAR(100) NOT NULL,
      token VARCHAR(255) UNIQUE NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      used BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `;
}

export async function createPasswordResetToken(username: string, token: string) {
  const sql = getDb();
  await sql`DELETE FROM password_reset_tokens WHERE username = ${username}`;
  await sql`
    INSERT INTO password_reset_tokens (username, token, expires_at)
    VALUES (${username}, ${token}, NOW() + INTERVAL '1 hour')
  `;
}

export async function getPasswordResetToken(token: string) {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM password_reset_tokens
    WHERE token = ${token} AND used = FALSE AND expires_at > NOW()
    LIMIT 1
  `;
  return rows.length > 0 ? rows[0] : null;
}

export async function markTokenUsed(token: string) {
  const sql = getDb();
  await sql`UPDATE password_reset_tokens SET used = TRUE WHERE token = ${token}`;
}

// Creates account only if username doesn't exist yet — never overwrites existing passwords
export async function createUserIfNotExists(data: {
  username: string;
  password_hash: string;
  therapist_slug: string | null;
  role: string;
  name: string;
}) {
  const sql = getDb();
  await sql`
    INSERT INTO users (username, password_hash, therapist_slug, role, name)
    VALUES (${data.username.toLowerCase()}, ${data.password_hash}, ${data.therapist_slug}, ${data.role}, ${data.name})
    ON CONFLICT (username) DO NOTHING
  `;
}

export async function updateUserByUsername(username: string, updates: { therapist_slug?: string | null; role?: string; name?: string }) {
  const sql = getDb();
  if (updates.therapist_slug !== undefined && updates.role !== undefined && updates.name !== undefined) {
    await sql`UPDATE users SET therapist_slug = ${updates.therapist_slug}, role = ${updates.role}, name = ${updates.name} WHERE username = ${username.toLowerCase()}`;
  } else if (updates.therapist_slug !== undefined && updates.role !== undefined) {
    await sql`UPDATE users SET therapist_slug = ${updates.therapist_slug}, role = ${updates.role} WHERE username = ${username.toLowerCase()}`;
  } else if (updates.therapist_slug !== undefined) {
    await sql`UPDATE users SET therapist_slug = ${updates.therapist_slug} WHERE username = ${username.toLowerCase()}`;
  } else if (updates.role !== undefined) {
    await sql`UPDATE users SET role = ${updates.role} WHERE username = ${username.toLowerCase()}`;
  }
}

export async function getAllUsers(): Promise<User[]> {
  const sql = getDb();
  const rows = await sql`SELECT id, username, therapist_slug, role, name, created_at FROM users ORDER BY name`;
  return rows as unknown as User[];
}

export interface Submission {
  id: number;
  therapist_slug: string;
  week_start: string;
  available: number;
  scheduled: number;
  seen: number;
  is_pto: boolean;
  notes: string;
  arrival_rate: number | null;
  utilization_rate: number | null;
  bonus_amount: number | null;
  evals_completed: number;
  evals_with_dev_codes: number;
  eval_bonus: number;
  locations: string;
  location_data: string; // JSON: { "Windsor": { available, scheduled, seen }, ... }
  recruitment_hires: number;
  recruitment_events: number;
  recruitment_bonus: number;
  role_bonus_data: string; // JSON for PCC/Equine role-specific data
  pto_caseload_full: boolean | null; // During PTO: is caseload ≥90% full?
  hours_worked?: number | null; // Hours worked on a PTO week
  created_at: string;
  // Manual override of the week's bonus (what was actually paid). When set, bonus_amount
  // already holds this value (eval/recruitment are zeroed) and the calc_* fields keep the
  // originally calculated numbers.
  bonus_paid?: number | null;
  bonus_paid_note?: string;
  bonus_paid_by?: string | null;
  bonus_paid_at?: string | null;
  calc_bonus_amount?: number | null;
  calc_eval_bonus?: number;
  calc_recruitment_bonus?: number;
}

// PCC role_bonus_data shape
export interface PCCBonusData {
  reschedules_seen: number;
  flex_seen: number;
  eval_slots: number;
  evals_filled: number;
  clinic_cancellations: number;
  reschedule_bonus: number;
  eval_bonus: number;
}

// PCC Assistant role_bonus_data shape (reschedule bonus only)
export interface PCCAssistantBonusData {
  reschedules_seen: number;
  flex_seen: number;
  reschedule_bonus: number;
}

// Equine role_bonus_data shape
export interface EquineBonusData {
  extra_walks: number;
  walk_bonus: number;
}

// Carolee Jaynes sponsorship bonus data shape
export interface SponsorshipBonusData {
  sponsorship_amount: number;
  sponsorship_bonus: number;
}

// Lexie McConnaughey (Marketing Director) role_bonus_data shape
export interface MarketingBonusData {
  // Bonus 1: Referrals
  ot_referrals: number;
  ot_openings: number;
  st_referrals: number;
  st_openings: number;
  new_doctor_referrals: number;
  new_daycare_screenings: number;
  referral_bonus: number;
  // Bonus 2: Meetings
  dropin_physician_visits: number;
  physician_meetings: number;
  non_physician_meetings: number;
  physician_tours: number;
  meeting_bonus: number;
  // Bonus 3: Sponsorships
  sponsorship_amount: number;
  sponsorship_recurring: boolean;
  sponsorship_bonus: number;
}

// Postgres DECIMAL columns come back from the Neon driver as strings ("41.0"), which
// makes totals concatenate ("0" + "41.0" + ...) and produce NaN. Convert them to
// real numbers once here so every dashboard and calculation gets numbers.
const SUBMISSION_NUMERIC_FIELDS = [
  "available", "scheduled", "seen", "arrival_rate", "utilization_rate",
  "bonus_amount", "eval_bonus", "recruitment_bonus", "bonus_paid",
  "evals_completed", "evals_with_dev_codes", "recruitment_hires", "recruitment_events", "hours_worked",
] as const;

export function normalizeSubmission(row: Record<string, unknown>): Submission {
  const out = { ...row };
  for (const f of SUBMISSION_NUMERIC_FIELDS) {
    const v = out[f];
    if (v !== null && v !== undefined) out[f] = Number(v);
  }
  // A manually entered "bonus paid" replaces the calculated bonus everywhere the bonus is
  // summed (dashboards, charts, clinic totals). The calculated values stay in calc_*.
  if (out.bonus_paid !== null && out.bonus_paid !== undefined) {
    out.calc_bonus_amount = out.bonus_amount as number | null;
    out.calc_eval_bonus = Number(out.eval_bonus) || 0;
    out.calc_recruitment_bonus = Number(out.recruitment_bonus) || 0;
    out.bonus_amount = out.bonus_paid;
    out.eval_bonus = 0;
    out.recruitment_bonus = 0;
  } else {
    out.bonus_paid = null;
  }
  return out as unknown as Submission;
}

// Saves (or clears, with null) the manually entered bonus paid for one week, and writes an
// entry to the adjustment log. Returns false if that week has no submission.
export async function setBonusPaid(data: {
  therapist_slug: string;
  week_start: string;
  bonus_paid: number | null;
  note: string;
  changed_by: string;
  calculated_total: number | null;
}): Promise<boolean> {
  const sql = getDb();
  const existing = await sql`
    SELECT bonus_paid FROM submissions
    WHERE therapist_slug = ${data.therapist_slug} AND week_start = ${data.week_start}
    LIMIT 1
  `;
  if (existing.length === 0) return false;
  const previous = existing[0].bonus_paid === null || existing[0].bonus_paid === undefined ? null : Number(existing[0].bonus_paid);
  await sql`
    UPDATE submissions SET
      bonus_paid = ${data.bonus_paid},
      bonus_paid_note = ${data.bonus_paid === null ? "" : data.note},
      bonus_paid_by = ${data.bonus_paid === null ? null : data.changed_by},
      bonus_paid_at = ${data.bonus_paid === null ? null : new Date().toISOString()}
    WHERE therapist_slug = ${data.therapist_slug} AND week_start = ${data.week_start}
  `;
  await sql`
    INSERT INTO bonus_adjustment_log (therapist_slug, week_start, previous_paid, new_paid, calculated_total, note, changed_by)
    VALUES (${data.therapist_slug}, ${data.week_start}, ${previous}, ${data.bonus_paid}, ${data.calculated_total}, ${data.note}, ${data.changed_by})
  `;
  return true;
}

export async function upsertSubmission(data: {
  therapist_slug: string;
  week_start: string;
  available: number;
  scheduled: number;
  seen: number;
  is_pto: boolean;
  notes: string;
  arrival_rate: number | null;
  utilization_rate: number | null;
  bonus_amount: number;
  evals_completed: number;
  evals_with_dev_codes: number;
  eval_bonus: number;
  locations: string;
  location_data: string;
  recruitment_hires: number;
  recruitment_events: number;
  recruitment_bonus: number;
  role_bonus_data: string;
  pto_caseload_full: boolean | null;
  hours_worked?: number | null;
}) {
  const sql = getDb();
  await sql`
    INSERT INTO submissions (therapist_slug, week_start, available, scheduled, seen, is_pto, notes, arrival_rate, utilization_rate, bonus_amount, evals_completed, evals_with_dev_codes, eval_bonus, locations, location_data, recruitment_hires, recruitment_events, recruitment_bonus, role_bonus_data, pto_caseload_full, hours_worked, updated_at)
    VALUES (${data.therapist_slug}, ${data.week_start}, ${data.available}, ${data.scheduled}, ${data.seen}, ${data.is_pto}, ${data.notes}, ${data.arrival_rate}, ${data.utilization_rate}, ${data.bonus_amount}, ${data.evals_completed}, ${data.evals_with_dev_codes}, ${data.eval_bonus}, ${data.locations}, ${data.location_data}, ${data.recruitment_hires}, ${data.recruitment_events}, ${data.recruitment_bonus}, ${data.role_bonus_data}, ${data.pto_caseload_full}, ${data.hours_worked ?? null}, CURRENT_TIMESTAMP)
    ON CONFLICT (therapist_slug, week_start)
    DO UPDATE SET
      available = EXCLUDED.available,
      scheduled = EXCLUDED.scheduled,
      seen = EXCLUDED.seen,
      is_pto = EXCLUDED.is_pto,
      notes = EXCLUDED.notes,
      arrival_rate = EXCLUDED.arrival_rate,
      utilization_rate = EXCLUDED.utilization_rate,
      bonus_amount = EXCLUDED.bonus_amount,
      evals_completed = EXCLUDED.evals_completed,
      evals_with_dev_codes = EXCLUDED.evals_with_dev_codes,
      eval_bonus = EXCLUDED.eval_bonus,
      locations = EXCLUDED.locations,
      location_data = EXCLUDED.location_data,
      recruitment_hires = EXCLUDED.recruitment_hires,
      recruitment_events = EXCLUDED.recruitment_events,
      recruitment_bonus = EXCLUDED.recruitment_bonus,
      role_bonus_data = EXCLUDED.role_bonus_data,
      pto_caseload_full = EXCLUDED.pto_caseload_full,
      hours_worked = EXCLUDED.hours_worked,
      updated_at = CURRENT_TIMESTAMP
  `;
}

export async function getSubmissions(therapistSlug: string): Promise<Submission[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM submissions
    WHERE therapist_slug = ${therapistSlug}
    ORDER BY week_start ASC
  `;
  return rows.map(normalizeSubmission);
}

export async function getAllSubmissions(): Promise<Submission[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM submissions
    ORDER BY week_start ASC, therapist_slug ASC
  `;
  return rows.map(normalizeSubmission);
}

export async function getSubmissionsByDateRange(
  start: string,
  end: string
): Promise<Submission[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM submissions
    WHERE week_start >= ${start} AND week_start <= ${end}
    ORDER BY week_start ASC, therapist_slug ASC
  `;
  return rows.map(normalizeSubmission);
}

export async function getSubmissionsFromWeek(
  therapistSlug: string,
  weekStart: string
): Promise<Submission[]> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM submissions
    WHERE therapist_slug = ${therapistSlug} AND week_start >= ${weekStart}
    ORDER BY week_start ASC
  `;
  return rows.map(normalizeSubmission);
}

export async function updateSubmissionAvailability(
  id: number,
  data: {
    available: number;
    utilization_rate: number | null;
    arrival_rate: number | null;
    bonus_amount: number;
    eval_bonus: number;
  }
): Promise<void> {
  const sql = getDb();
  await sql`
    UPDATE submissions SET
      available = ${data.available},
      utilization_rate = ${data.utilization_rate},
      arrival_rate = ${data.arrival_rate},
      bonus_amount = ${data.bonus_amount},
      eval_bonus = ${data.eval_bonus},
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ${id}
  `;
}

export async function deleteSubmission(
  therapistSlug: string,
  weekStart: string
): Promise<void> {
  const sql = getDb();
  await sql`
    DELETE FROM submissions
    WHERE therapist_slug = ${therapistSlug} AND week_start = ${weekStart}
  `;
}

export async function getSubmission(
  therapistSlug: string,
  weekStart: string
): Promise<Submission | null> {
  const sql = getDb();
  const rows = await sql`
    SELECT * FROM submissions
    WHERE therapist_slug = ${therapistSlug} AND week_start = ${weekStart}
    LIMIT 1
  `;
  return rows.length > 0 ? normalizeSubmission(rows[0]) : null;
}

// ─── Week-start normalisation ─────────────────────────────────────────────────

export interface WeekFixReport {
  moved: { therapist_slug: string; from: string; to: string }[];
  merged: { therapist_slug: string; kept: string; deleted: string; kept_scheduled: number; deleted_scheduled: number }[];
  skipped: { therapist_slug: string; week_start: string; reason: string }[];
}

export async function fixWeekStarts(dryRun = false): Promise<WeekFixReport> {
  const sql = getDb();
  const report: WeekFixReport = { moved: [], merged: [], skipped: [] };

  // Find all non-Monday submissions + their target Monday
  // Sunday (DOW=0) → next day (+1); all other non-Mondays → previous ISO Monday
  const rows = await sql`
    SELECT
      id,
      therapist_slug,
      week_start::text as week_start,
      scheduled,
      seen,
      CASE
        WHEN EXTRACT(DOW FROM week_start) = 0
          THEN (week_start + INTERVAL '1 day')::date::text
        ELSE
          date_trunc('week', week_start::timestamp)::date::text
      END AS target_monday
    FROM submissions
    WHERE EXTRACT(DOW FROM week_start) != 1
    ORDER BY therapist_slug, week_start
  `;

  for (const row of rows) {
    const { id, therapist_slug, week_start, scheduled, target_monday } = row as {
      id: number; therapist_slug: string; week_start: string;
      scheduled: number; target_monday: string;
    };

    // Check for an existing Monday entry for the same therapist+week
    const conflicts = await sql`
      SELECT id, scheduled
      FROM submissions
      WHERE therapist_slug = ${therapist_slug} AND week_start = ${target_monday}
    `;

    if (conflicts.length === 0) {
      // No conflict — just rename the date
      report.moved.push({ therapist_slug, from: week_start, to: target_monday });
      if (!dryRun) {
        await sql`UPDATE submissions SET week_start = ${target_monday} WHERE id = ${id}`;
      }
    } else {
      const conflict = conflicts[0] as { id: number; scheduled: number };
      // Keep whichever has more scheduled appointments; delete the other
      const keepNonMonday = Number(scheduled) >= Number(conflict.scheduled);
      const keepId   = keepNonMonday ? id           : conflict.id;
      const deleteId = keepNonMonday ? conflict.id  : id;
      const keptDate = keepNonMonday ? week_start    : target_monday;
      const deletedDate = keepNonMonday ? target_monday : week_start;

      report.merged.push({
        therapist_slug,
        kept: keptDate,
        deleted: deletedDate,
        kept_scheduled: keepNonMonday ? Number(scheduled) : Number(conflict.scheduled),
        deleted_scheduled: keepNonMonday ? Number(conflict.scheduled) : Number(scheduled),
      });

      if (!dryRun) {
        await sql`DELETE FROM submissions WHERE id = ${deleteId}`;
        if (keepNonMonday) {
          await sql`UPDATE submissions SET week_start = ${target_monday} WHERE id = ${keepId}`;
        }
        // If the Monday entry wins it's already at the right date — nothing to update
      }
    }
  }

  return report;
}

// ─── Staff archiving ──────────────────────────────────────────────────────────

export async function setUserArchived(therapistSlug: string, archived: boolean): Promise<void> {
  const sql = getDb();
  await sql`UPDATE users SET is_archived = ${archived} WHERE therapist_slug = ${therapistSlug}`;
}

export async function getArchivedSlugs(): Promise<string[]> {
  const sql = getDb();
  const rows = await sql`SELECT therapist_slug FROM users WHERE is_archived = TRUE AND therapist_slug IS NOT NULL`;
  return rows.map((r) => r.therapist_slug as string);
}

// ─── Custom staff (DB-managed) ────────────────────────────────────────────────

export interface CustomStaffRow {
  id: number;
  slug: string;
  name: string;
  role: string;
  hours_per_week: number;
  expected_visits: number;
  is_clinical_director: boolean;
  director_location: string | null;
  hire_date: string | null;
  work_locations: string;
  email: string | null;
  no_bonus: boolean;
  admin_time_note: string;
  additional_roles_note: string;
  reports_to: string;
}

export async function getAllCustomStaff(): Promise<CustomStaffRow[]> {
  const sql = getDb();
  const rows = await sql`SELECT * FROM custom_staff ORDER BY name ASC`;
  return rows as unknown as CustomStaffRow[];
}

export async function getCustomStaffBySlug(slug: string): Promise<CustomStaffRow | null> {
  const sql = getDb();
  const rows = await sql`SELECT * FROM custom_staff WHERE slug = ${slug} LIMIT 1`;
  return rows.length > 0 ? (rows[0] as unknown as CustomStaffRow) : null;
}

// ─── Hours overrides ──────────────────────────────────────────────────────────

export async function upsertHoursOverride(slug: string, hoursPerWeek: number): Promise<void> {
  const sql = getDb();
  await sql`
    INSERT INTO staff_hours_overrides (slug, hours_per_week, updated_at)
    VALUES (${slug}, ${hoursPerWeek}, CURRENT_TIMESTAMP)
    ON CONFLICT (slug) DO UPDATE SET
      hours_per_week = EXCLUDED.hours_per_week,
      updated_at = CURRENT_TIMESTAMP
  `;
}

export async function getHoursOverride(slug: string): Promise<number | null> {
  const sql = getDb();
  const rows = await sql`SELECT hours_per_week FROM staff_hours_overrides WHERE slug = ${slug} LIMIT 1`;
  return rows.length > 0 ? Number(rows[0].hours_per_week) : null;
}

export async function getAllHoursOverrides(): Promise<Record<string, number>> {
  const sql = getDb();
  const rows = await sql`SELECT slug, hours_per_week FROM staff_hours_overrides`;
  const result: Record<string, number> = {};
  for (const r of rows) result[r.slug as string] = Number(r.hours_per_week);
  return result;
}

// ─── Available slot overrides ─────────────────────────────────────────────────

export async function upsertAvailableOverride(slug: string, availableSlots: number): Promise<void> {
  const sql = getDb();
  await sql`
    INSERT INTO staff_available_overrides (slug, available_slots, updated_at)
    VALUES (${slug}, ${availableSlots}, CURRENT_TIMESTAMP)
    ON CONFLICT (slug) DO UPDATE SET
      available_slots = EXCLUDED.available_slots,
      updated_at = CURRENT_TIMESTAMP
  `;
}

export async function getAvailableOverride(slug: string): Promise<number | null> {
  const sql = getDb();
  const rows = await sql`SELECT available_slots FROM staff_available_overrides WHERE slug = ${slug} LIMIT 1`;
  return rows.length > 0 ? Number(rows[0].available_slots) : null;
}

export async function getAllAvailableOverrides(): Promise<Record<string, number>> {
  const sql = getDb();
  const rows = await sql`SELECT slug, available_slots FROM staff_available_overrides`;
  const result: Record<string, number> = {};
  for (const r of rows) result[r.slug as string] = Number(r.available_slots);
  return result;
}

export async function clearAvailableOverride(slug: string): Promise<void> {
  const sql = getDb();
  await sql`DELETE FROM staff_available_overrides WHERE slug = ${slug}`;
}

// ─── Settings overrides (locations + noBonus for hardcoded staff) ─────────────

interface SettingsOverride {
  work_locations: string;
  no_bonus: boolean;
  admin_time_note: string;
  additional_roles_note: string;
  reports_to: string;
}

// Merges the given fields onto whatever override already exists (or hardcoded-staff
// defaults) so updating e.g. just the notes doesn't clobber work_locations/no_bonus.
export async function upsertSettingsOverride(slug: string, updates: {
  workLocations?: string;
  noBonus?: boolean;
  adminTimeNote?: string;
  additionalRolesNote?: string;
  reportsTo?: string;
}): Promise<void> {
  const sql = getDb();
  const current = await getSettingsOverride(slug);
  const merged = {
    work_locations: updates.workLocations !== undefined ? updates.workLocations : (current?.work_locations ?? ""),
    no_bonus: updates.noBonus !== undefined ? updates.noBonus : (current?.no_bonus ?? false),
    admin_time_note: updates.adminTimeNote !== undefined ? updates.adminTimeNote : (current?.admin_time_note ?? ""),
    additional_roles_note: updates.additionalRolesNote !== undefined ? updates.additionalRolesNote : (current?.additional_roles_note ?? ""),
    reports_to: updates.reportsTo !== undefined ? updates.reportsTo : (current?.reports_to ?? ""),
  };
  await sql`
    INSERT INTO staff_settings_overrides (slug, work_locations, no_bonus, admin_time_note, additional_roles_note, reports_to, updated_at)
    VALUES (${slug}, ${merged.work_locations}, ${merged.no_bonus}, ${merged.admin_time_note}, ${merged.additional_roles_note}, ${merged.reports_to}, CURRENT_TIMESTAMP)
    ON CONFLICT (slug) DO UPDATE SET
      work_locations = EXCLUDED.work_locations,
      no_bonus = EXCLUDED.no_bonus,
      admin_time_note = EXCLUDED.admin_time_note,
      additional_roles_note = EXCLUDED.additional_roles_note,
      reports_to = EXCLUDED.reports_to,
      updated_at = CURRENT_TIMESTAMP
  `;
}

export async function getSettingsOverride(slug: string): Promise<SettingsOverride | null> {
  const sql = getDb();
  const rows = await sql`SELECT work_locations, no_bonus, admin_time_note, additional_roles_note, reports_to FROM staff_settings_overrides WHERE slug = ${slug} LIMIT 1`;
  return rows.length > 0 ? (rows[0] as unknown as SettingsOverride) : null;
}

export async function getAllSettingsOverrides(): Promise<Record<string, SettingsOverride>> {
  const sql = getDb();
  const rows = await sql`SELECT slug, work_locations, no_bonus, admin_time_note, additional_roles_note, reports_to FROM staff_settings_overrides`;
  const result: Record<string, SettingsOverride> = {};
  for (const r of rows) {
    const row = r as { slug: string } & SettingsOverride;
    result[row.slug] = { work_locations: row.work_locations, no_bonus: row.no_bonus, admin_time_note: row.admin_time_note, additional_roles_note: row.additional_roles_note, reports_to: row.reports_to ?? "" };
  }
  return result;
}

export async function upsertCustomStaff(data: {
  slug: string;
  name: string;
  role: string;
  hours_per_week: number;
  expected_visits: number;
  is_clinical_director: boolean;
  director_location: string | null;
  hire_date: string | null;
  work_locations: string;
  email: string | null;
  no_bonus: boolean;
  admin_time_note?: string;
  additional_roles_note?: string;
  reports_to?: string;
}): Promise<void> {
  const sql = getDb();
  const adminTimeNote = data.admin_time_note ?? "";
  const additionalRolesNote = data.additional_roles_note ?? "";
  const reportsTo = data.reports_to ?? "";
  await sql`
    INSERT INTO custom_staff (slug, name, role, hours_per_week, expected_visits, is_clinical_director, director_location, hire_date, work_locations, email, no_bonus, admin_time_note, additional_roles_note, reports_to)
    VALUES (${data.slug}, ${data.name}, ${data.role}, ${data.hours_per_week}, ${data.expected_visits}, ${data.is_clinical_director}, ${data.director_location}, ${data.hire_date}, ${data.work_locations}, ${data.email}, ${data.no_bonus}, ${adminTimeNote}, ${additionalRolesNote}, ${reportsTo})
    ON CONFLICT (slug) DO UPDATE SET
      name = EXCLUDED.name,
      role = EXCLUDED.role,
      hours_per_week = EXCLUDED.hours_per_week,
      expected_visits = EXCLUDED.expected_visits,
      is_clinical_director = EXCLUDED.is_clinical_director,
      director_location = EXCLUDED.director_location,
      hire_date = EXCLUDED.hire_date,
      work_locations = EXCLUDED.work_locations,
      email = EXCLUDED.email,
      no_bonus = EXCLUDED.no_bonus,
      admin_time_note = EXCLUDED.admin_time_note,
      additional_roles_note = EXCLUDED.additional_roles_note,
      reports_to = EXCLUDED.reports_to
  `;
}
