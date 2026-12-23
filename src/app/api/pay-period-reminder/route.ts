import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { getAllCustomStaff, getArchivedSlugs, initDb } from "@/lib/db";
import { THERAPISTS, customStaffRowToTherapist, type Therapist } from "@/lib/therapists";
import { compareByLastName } from "@/lib/sortStaff";
import { dateOnly } from "@/lib/weeklyStatus";
import { auth, type SessionWithRole } from "@/lib/auth";

// End-of-pay-period reminder, sent to every active staff member with an email on the 1st
// and the 15th of each month (see vercel.json). It is marked high priority/urgent.
//   Add ?dry=1 to see who WOULD be emailed without sending anything.
//   Add ?test=someone@integratedpeds.com to send ONE copy, marked [TEST], to that staff
//   member's address only (it must be an address on the staff roster). Works on any day.
//   Outside the 1st and 15th nothing is sent unless ?force=1 is added (so a stray visit to
//   this URL can't email the whole clinic).

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function longDate(iso: string): string {
  return new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

// Pay periods run 1st-15th and 16th-end of month. On the 1st the period that just ended is
// the 16th through the last day of last month; on the 15th it is the 1st through the 15th.
function payPeriodFor(today: string): { start: string; end: string } {
  const [y, m, d] = today.split("-").map(Number);
  if (d >= 15) return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-15` };
  const prev = new Date(Date.UTC(y, m - 1, 0)); // last day of the previous month
  const py = prev.getUTCFullYear();
  const pm = prev.getUTCMonth() + 1;
  return { start: `${py}-${pad(pm)}-16`, end: `${py}-${pad(pm)}-${pad(prev.getUTCDate())}` };
}

export async function GET(request: NextRequest) {
  try {
    const dryRun = request.nextUrl.searchParams.get("dry") === "1";
    const force = request.nextUrl.searchParams.get("force") === "1";
    const testEmail = (request.nextUrl.searchParams.get("test") || "").trim().toLowerCase();
    const secret = request.nextUrl.searchParams.get("secret");
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get("authorization");

    // This emails everyone: only the cron job (or a logged-in admin/director) may run it
    const hasSecret = !!cronSecret && (authHeader === `Bearer ${cronSecret}` || secret === cronSecret);
    const session = hasSecret ? null : ((await auth()) as SessionWithRole | null);
    const isAuthorized = hasSecret || session?.role === "admin" || session?.role === "director";
    if (!isAuthorized) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
      return NextResponse.json({ error: "RESEND_API_KEY not configured" }, { status: 500 });
    }
    const fromEmail = process.env.REMINDER_FROM_EMAIL || "reminders@integratedpeds.com";
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://ipta.online";

    const today = new Date().toISOString().split("T")[0]; // server runs in UTC
    const dayOfMonth = Number(today.split("-")[2]);
    if (!dryRun && !force && !testEmail && dayOfMonth !== 1 && dayOfMonth !== 15) {
      return NextResponse.json({
        success: true,
        message: "Not the 1st or 15th, so nothing was sent. Add &force=1 to send anyway.",
        sent: 0,
      });
    }

    const period = payPeriodFor(today);
    const periodLabel = `${longDate(period.start)} – ${longDate(period.end)}`;

    // Everyone active with an email who has already started (hardcoded staff + Manage Staff)
    await initDb().catch(() => {});
    const [customStaff, archivedSlugs] = await Promise.all([getAllCustomStaff(), getArchivedSlugs()]);
    const archived = new Set(archivedSlugs);
    const recipients: Therapist[] = [...THERAPISTS, ...customStaff.map(customStaffRowToTherapist)]
      .filter((t) => !archived.has(t.slug) && !!t.email && (!t.hireDate || !dateOnly(t.hireDate) || dateOnly(t.hireDate) <= period.end))
      .sort(compareByLastName);

    // Test mode: only the one staff member whose address was given, never anyone else
    const testRecipients = testEmail ? recipients.filter((t) => t.email!.toLowerCase() === testEmail) : null;
    if (testRecipients && testRecipients.length === 0) {
      return NextResponse.json(
        { error: "That address isn't on the staff roster, so no test was sent." },
        { status: 400 }
      );
    }
    const toSend = testRecipients ?? recipients;

    if (dryRun) {
      return NextResponse.json({
        success: true,
        dryRun: true,
        today,
        pay_period: period,
        total: toSend.length,
        would_email: toSend.map((t) => ({ name: t.name, email: t.email })),
      });
    }

    const subject = `${testRecipients ? "[TEST] " : ""}URGENT: End of pay period (${periodLabel}) — action needed today`;
    const buildHtml = (t: Therapist) => {
      const firstName = escapeHtml(t.name.split(" ")[0]);
      const link = `${appUrl}/dashboard/${t.slug}`;
      return `
      <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto;">
        <div style="background:#b91c1c; color:#ffffff; padding:12px 16px; border-radius:8px 8px 0 0; font-weight:700; letter-spacing:0.5px;">
          URGENT &mdash; END OF PAY PERIOD
        </div>
        <div style="border:2px solid #b91c1c; border-top:none; border-radius:0 0 8px 8px; padding:20px;">
          <p>Hi ${firstName},</p>
          <p>The pay period <strong>${periodLabel}</strong> has ended. Please take care of the following right away:</p>
          <ol style="padding-left:20px; line-height:1.6;">
            <li><strong>Make sure your dashboard is up to date.</strong></li>
            <li><strong>Make sure all PTO, holiday and unpaid time off is entered in QuickBooks.</strong></li>
            <li><strong>Make sure all of your hours are correct in QuickBooks.</strong></li>
          </ol>
          <p>Payroll can't be finalized until this is done, so please don't put it off.</p>
          <a href="${link}" style="display: inline-block; background: #b91c1c; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; margin-top: 8px;">Open My Dashboard</a>
          <p style="color:#374151; margin-top:20px; font-size:13px; border-top:1px solid #e5e7eb; padding-top:12px;"><strong>Don't see our emails?</strong> Check your <strong>Updates</strong> tab and your <strong>Spam</strong> folder. If this landed in either, drag it to your Primary tab (or choose &ldquo;Not spam&rdquo;) so future reminders from reminders@integratedpeds.com reach your inbox.</p>
          <p style="color: #6b7280; margin-top: 24px; font-size: 13px;">&mdash; IPTA Dashboard. This reminder is sent on the 1st and 15th of every month.</p>
        </div>
      </div>`;
    };

    // Sent in batches (up to 100 per request) and flagged high priority so mail apps mark it urgent
    const resend = new Resend(resendKey);
    const headers = { "X-Priority": "1 (Highest)", Importance: "high", Priority: "urgent" };
    const results: { name: string; email: string; status: string }[] = [];
    for (let i = 0; i < toSend.length; i += 100) {
      const chunk = toSend.slice(i, i + 100);
      try {
        const { error } = await resend.batch.send(
          chunk.map((t) => ({ from: fromEmail, to: t.email!, subject, html: buildHtml(t), headers }))
        );
        if (error) throw new Error(`${error.name}: ${error.message}`);
        for (const t of chunk) results.push({ name: t.name, email: t.email!, status: "sent" });
      } catch (err) {
        for (const t of chunk) results.push({ name: t.name, email: t.email!, status: `failed: ${String(err)}` });
      }
    }

    return NextResponse.json({
      success: true,
      pay_period: period,
      test: !!testRecipients,
      sent: results.filter((r) => r.status === "sent").length,
      total: toSend.length,
      results,
    });
  } catch (error) {
    console.error("Pay period reminder error:", error);
    return NextResponse.json({ error: "Failed to send pay period reminders", details: String(error) }, { status: 500 });
  }
}
