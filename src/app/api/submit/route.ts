import { NextRequest, NextResponse } from "next/server";
import { upsertSubmission, deleteSubmission, initDb, getCustomStaffBySlug, getHoursOverride, getAvailableOverride, getSettingsOverride } from "@/lib/db";
import { getTherapistBySlug, customStaffRowToTherapist } from "@/lib/therapists";
import type { Therapist } from "@/lib/therapists";

function applyHoursOverride(therapist: Therapist, newHours: number): Therapist {
  const FT_HOURS = 32;
  const PRORATE_BASE = 40;
  const isFullTime = newHours >= FT_HOURS;
  return {
    ...therapist,
    hoursPerWeek: newHours,
    isFullTime,
    proRateFactor: isFullTime ? 1.0 : Math.round((newHours / PRORATE_BASE) * 10000) / 10000,
  };
}
import { calculateBonus, ptoHoursRule, getArrivalRate, calculateEvalBonus, calculateCDIndividualBonus, calculateNicoleIndividualBonus, calculateRecruitmentBonus, calculatePCCRescheduleBonus, calculatePCCEvalBonus, calculateEquineWalkBonus, calculateSponsorshipBonus, SPONSORSHIP_SLUG, MARKETING_SLUG, calculateMarketingReferralBonus, calculateMarketingMeetingBonus, calculateMarketingSponsorshipBonus } from "@/lib/bonus";
import { auth, type SessionWithRole } from "@/lib/auth";
import { sessionRoleFor, computeSessionResult } from "@/lib/sessionTime";

export async function POST(request: NextRequest) {
  try {
    // Ensure all DB columns exist (safe no-op if already present)
    await initDb();

    const session = (await auth()) as SessionWithRole | null;
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { therapist_slug, week_start, available, scheduled, seen, is_pto, notes, evals_completed, evals_with_dev_codes, locations, location_data, recruitment_hires, recruitment_events, role_bonus_data: roleBonusInput, pto_caseload_full } = body;

    if (!therapist_slug || !week_start) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Therapists can only submit for themselves; directors and admins can submit for anyone
    if (
      session.role === "therapist" &&
      session.therapist_slug !== therapist_slug
    ) {
      return NextResponse.json(
        { error: "You can only submit data for yourself" },
        { status: 403 }
      );
    }

    let therapist = getTherapistBySlug(therapist_slug);
    if (!therapist) {
      const customRow = await getCustomStaffBySlug(therapist_slug);
      if (customRow) therapist = customStaffRowToTherapist(customRow);
    }
    if (!therapist) {
      return NextResponse.json(
        { error: "Therapist not found" },
        { status: 404 }
      );
    }

    // Apply hours override if admin has updated this staff member's hours
    const isHardcoded = !!getTherapistBySlug(therapist_slug);
    const [hoursOverride, availableOverride, settingsOverride] = await Promise.all([
      getHoursOverride(therapist_slug),
      getAvailableOverride(therapist_slug),
      isHardcoded ? getSettingsOverride(therapist_slug) : Promise.resolve(null),
    ]);

    if (hoursOverride !== null && hoursOverride !== therapist.hoursPerWeek) {
      therapist = applyHoursOverride(therapist, hoursOverride);
    }

    // Apply location/noBonus overrides for hardcoded staff
    if (settingsOverride) {
      therapist = { ...therapist, noBonus: settingsOverride.no_bonus };
    }

    // Check if admin has set a fixed available slots value for this therapist
    // (availableOverride already fetched above)

    // If location_data is provided (per-location breakdown), compute totals from it
    let avail: number;
    let sched: number;
    let seenCount: number;
    let locationDataStr = "";
    // Evaluations / developmental testing entered with the session lengths
    let usedSessionEntry = false;
    let sessionEvalTotal = 0;
    let sessionDevTotal = 0;

    if (location_data && typeof location_data === "object" && Object.keys(location_data).length > 0) {
      // Where session lengths were entered, recalculate seen visits and billable time here
      // so what is stored always follows the rules, whatever the browser sent
      const sessionRole = sessionRoleFor(therapist);
      if (sessionRole) {
        for (const loc of Object.values(location_data) as Record<string, unknown>[]) {
          if (loc && typeof loc === "object" && loc.sessions && typeof loc.sessions === "object") {
            const r = computeSessionResult(
              sessionRole,
              loc.sessions as Record<string, number>,
              Number(loc.evals) || 0,
              Number(loc.dev_tests) || 0,
              Number(loc.new_patients) || 0
            );
            loc.seen = r.visits;
            loc.billable_min = r.billableMinutes;
            loc.extra_visits = r.extraVisits;
            loc.evals = r.evals;
            loc.dev_tests = r.devTests;
            loc.new_patients = r.newPatients;
            delete loc.extra_min;
            usedSessionEntry = true;
            sessionEvalTotal += r.evals;
            sessionDevTotal += r.devTests;
          }
        }
      } else {
        // Not enabled for this person: ignore any session lengths that were sent
        for (const loc of Object.values(location_data) as Record<string, unknown>[]) {
          if (loc && typeof loc === "object") {
            delete loc.sessions;
            delete loc.extra_min;
            delete loc.evals;
            delete loc.dev_tests;
            delete loc.new_patients;
          }
        }
      }
      // Sum up per-location scheduled/seen; available comes from admin override if set
      avail = 0;
      sched = 0;
      seenCount = 0;
      for (const loc of Object.values(location_data) as { available: number; scheduled: number; seen: number }[]) {
        avail += parseInt(String(loc.available)) || 0;
        sched += parseFloat(String(loc.scheduled)) || 0;
        seenCount += parseFloat(String(loc.seen)) || 0;
      }
      locationDataStr = JSON.stringify(location_data);
    } else {
      avail = parseInt(available) || 0;
      sched = parseFloat(scheduled) || 0;
      seenCount = parseFloat(seen) || 0;
    }

    const pto = Boolean(is_pto);
    // Admin-set available overrides whatever the form submitted, except on PTO weeks, where
    // the staff member enters their own reduced available and the 90% is based on that
    if (availableOverride !== null && !pto) {
      avail = availableOverride;
    }
    // Without it there would be nothing to measure the 90% against
    if (pto && sched > 0 && avail <= 0 && !["PCC", "PCC-Asst", "Equine", "Marketing"].includes(therapist.role)) {
      return NextResponse.json(
        { error: "This is a PTO week: enter your available visits for the hours you worked, then submit again." },
        { status: 400 }
      );
    }
    // When evals and developmental codes are entered with the session lengths they are kept
    // separate: evals_completed is evals only, evals_with_dev_codes is developmental codes only.
    // OTRs bonus on 3+ developmental codes in the week, SLPs on 3+ evals. Otherwise the weekly
    // boxes are used.
    const evalsCount = usedSessionEntry ? sessionEvalTotal : (parseInt(evals_completed) || 0);
    const evalsDevCodes = usedSessionEntry ? sessionDevTotal : (parseInt(evals_with_dev_codes) || 0);

    let arrivalRate: number | null = null;
    let utilizationRate: number | null = null;
    // Hours worked on a PTO week (full-time staff can still bonus at 20+ hours)
    const hoursWorkedRaw = body.hours_worked;
    const hoursWorked: number | null =
      pto && hoursWorkedRaw !== null && hoursWorkedRaw !== undefined && hoursWorkedRaw !== "" && Number.isFinite(Number(hoursWorkedRaw))
        ? Math.min(Math.max(Number(hoursWorkedRaw), 0), 80)
        : null;
    let bonusAmount = 0;

    // Calculate utilization — runs even on PTO weeks if data was entered
    if (avail > 0) {
      utilizationRate = sched / avail;
    }

    // Full-time staff on a PTO week who entered hours worked (null = rule doesn't apply)
    const ptoRule = ptoHoursRule(therapist.hoursPerWeek, pto, hoursWorked);

    if (sched > 0) {
      arrivalRate = getArrivalRate(sched, seenCount, avail);
      if (arrivalRate !== null && !therapist.noBonus) {
        if (therapist.role === "Director") {
          // Nicole Summerson — individual productivity bonus (Bonus 3)
          bonusAmount = calculateNicoleIndividualBonus(arrivalRate, seenCount);
        } else if (therapist.isClinicalDirector) {
          // Clinical directors qualify when scheduled >= 90% of available
          bonusAmount = calculateCDIndividualBonus(arrivalRate, utilizationRate);
        } else if (ptoRule) {
          // Tier for the hours actually worked
          bonusAmount = calculateBonus(arrivalRate, ptoRule.tierHours, utilizationRate);
        } else {
          bonusAmount = calculateBonus(arrivalRate, therapist.hoursPerWeek, utilizationRate);
        }
      }
    }

    // Calculate eval bonus (OTR: 3+ evals with dev codes, SLP: 3+ evals)
    // (clinical directors and tracking-only staff have no eval bonus)
    let evalBonus = therapist.isClinicalDirector || therapist.noBonus
      ? 0
      : calculateEvalBonus(therapist.role, evalsCount, evalsDevCodes);

    // Calculate recruitment bonus (Nicole Summerson only)
    const recHires = parseInt(String(recruitment_hires)) || 0;
    const recEvents = parseInt(String(recruitment_events)) || 0;
    const recruitmentBonus = therapist.role === "Director"
      ? calculateRecruitmentBonus(recHires, recEvents)
      : 0;

    // Calculate PCC-specific bonuses
    let roleBonusDataStr = "";
    let pccRescheduleBonus = 0;
    let pccEvalBonus = 0;
    let equineWalkBonus = 0;

    if (therapist.role === "PCC" && roleBonusInput) {
      const rbd = roleBonusInput;
      const reschedulesSeen = parseInt(String(rbd.reschedules_seen)) || 0;
      const flexSeen = parseInt(String(rbd.flex_seen)) || 0;
      const evalSlots = parseInt(String(rbd.eval_slots)) || 0;
      const evalsFilled = parseInt(String(rbd.evals_filled)) || 0;
      const clinicCancellations = parseInt(String(rbd.clinic_cancellations)) || 0;

      pccRescheduleBonus = calculatePCCRescheduleBonus(reschedulesSeen, flexSeen);
      pccEvalBonus = calculatePCCEvalBonus(evalsFilled, evalSlots, clinicCancellations);

      roleBonusDataStr = JSON.stringify({
        reschedules_seen: reschedulesSeen,
        flex_seen: flexSeen,
        eval_slots: evalSlots,
        evals_filled: evalsFilled,
        clinic_cancellations: clinicCancellations,
        reschedule_bonus: pccRescheduleBonus,
        eval_bonus: pccEvalBonus,
      });
      // For PCC, bonus_amount stores the sum of reschedule + eval bonuses
      bonusAmount = pccRescheduleBonus + pccEvalBonus;
    }

    // PCC Assistant — reschedule bonus only (no eval or patient arrivals)
    if (therapist.role === "PCC-Asst" && roleBonusInput) {
      const rbd = roleBonusInput;
      const reschedulesSeen = parseInt(String(rbd.reschedules_seen)) || 0;
      const flexSeen = parseInt(String(rbd.flex_seen)) || 0;

      pccRescheduleBonus = calculatePCCRescheduleBonus(reschedulesSeen, flexSeen);

      roleBonusDataStr = JSON.stringify({
        reschedules_seen: reschedulesSeen,
        flex_seen: flexSeen,
        reschedule_bonus: pccRescheduleBonus,
      });
      bonusAmount = pccRescheduleBonus;
    }

    // All Equine team members get walk bonus (including Marley)
    if (therapist.role === "Equine" && roleBonusInput) {
      const rbd = roleBonusInput;
      const extraWalks = parseInt(String(rbd.extra_walks)) || 0;
      equineWalkBonus = calculateEquineWalkBonus(extraWalks);

      roleBonusDataStr = JSON.stringify({
        extra_walks: extraWalks,
        walk_bonus: equineWalkBonus,
      });
      // For Equine staff, bonus_amount stores walk bonus
      bonusAmount = equineWalkBonus;
    }

    // Lexie McConnaughey — Marketing Director bonus
    if (therapist.role === "Marketing" && roleBonusInput) {
      const rbd = roleBonusInput;
      const otReferrals = parseInt(String(rbd.ot_referrals)) || 0;
      const otOpenings = parseInt(String(rbd.ot_openings)) || 0;
      const stReferrals = parseInt(String(rbd.st_referrals)) || 0;
      const stOpenings = parseInt(String(rbd.st_openings)) || 0;
      const newDoctorReferrals = parseInt(String(rbd.new_doctor_referrals)) || 0;
      const newDaycareScreenings = parseInt(String(rbd.new_daycare_screenings)) || 0;
      const dropinVisits = parseInt(String(rbd.dropin_physician_visits)) || 0;
      const physicianMeetings = parseInt(String(rbd.physician_meetings)) || 0;
      const nonPhysicianMeetings = parseInt(String(rbd.non_physician_meetings)) || 0;
      const physicianTours = parseInt(String(rbd.physician_tours)) || 0;
      const sponsorshipAmt = parseFloat(String(rbd.sponsorship_amount)) || 0;
      const sponsorshipRecurring = Boolean(rbd.sponsorship_recurring);

      const referralBonus = calculateMarketingReferralBonus(
        otReferrals, otOpenings, stReferrals, stOpenings,
        newDoctorReferrals, newDaycareScreenings
      );
      const meetingBonus = calculateMarketingMeetingBonus(
        dropinVisits, physicianMeetings, nonPhysicianMeetings, physicianTours
      );
      const mktSponsorshipBonus = calculateMarketingSponsorshipBonus(sponsorshipAmt);

      roleBonusDataStr = JSON.stringify({
        ot_referrals: otReferrals,
        ot_openings: otOpenings,
        st_referrals: stReferrals,
        st_openings: stOpenings,
        new_doctor_referrals: newDoctorReferrals,
        new_daycare_screenings: newDaycareScreenings,
        referral_bonus: referralBonus,
        dropin_physician_visits: dropinVisits,
        physician_meetings: physicianMeetings,
        non_physician_meetings: nonPhysicianMeetings,
        physician_tours: physicianTours,
        meeting_bonus: meetingBonus,
        sponsorship_amount: sponsorshipAmt,
        sponsorship_recurring: sponsorshipRecurring,
        sponsorship_bonus: mktSponsorshipBonus,
      });
      bonusAmount = referralBonus + meetingBonus + mktSponsorshipBonus;
    }

    // Carolee Jaynes — Sponsorship bonus (on top of regular OTR bonus)
    if (therapist_slug === SPONSORSHIP_SLUG && roleBonusInput) {
      const sponsorshipAmount = parseFloat(String(roleBonusInput.sponsorship_amount)) || 0;
      const sponsorshipBonus = calculateSponsorshipBonus(sponsorshipAmount);

      roleBonusDataStr = JSON.stringify({
        sponsorship_amount: sponsorshipAmount,
        sponsorship_bonus: sponsorshipBonus,
      });
      // Add sponsorship bonus on top of the arrival rate bonus already calculated
      bonusAmount += sponsorshipBonus;
    }

    // PTO 50% rule: on PTO weeks, only pay bonuses if staff worked ≥ 50% of available hours
    // (scheduled / available >= 0.50). Below that threshold, zero out all bonuses.
    // Full-time staff who entered hours worked qualify on hours (20+) instead of that 50% rule
    const ptoBonusEligible = ptoRule ? ptoRule.eligible : !pto || avail === 0 || sched / avail >= 0.5;
    let finalRecruitmentBonus = recruitmentBonus;
    if (!ptoBonusEligible) {
      bonusAmount = 0;
      evalBonus = 0;
      pccRescheduleBonus = 0;
      pccEvalBonus = 0;
      equineWalkBonus = 0;
      finalRecruitmentBonus = 0;
      roleBonusDataStr = "";
    }

    // pto_caseload_full: true = "yes", false = "no", null = not answered
    const ptoCaseloadFull: boolean | null =
      pto_caseload_full === true || pto_caseload_full === "yes"
        ? true
        : pto_caseload_full === false || pto_caseload_full === "no"
        ? false
        : null;

    await upsertSubmission({
      therapist_slug,
      week_start,
      available: avail,
      scheduled: sched,
      seen: seenCount,
      is_pto: pto,
      hours_worked: hoursWorked,
      notes: notes || "",
      arrival_rate: arrivalRate,
      utilization_rate: utilizationRate,
      bonus_amount: bonusAmount,
      evals_completed: evalsCount,
      evals_with_dev_codes: evalsDevCodes,
      eval_bonus: evalBonus,
      locations: locations || "",
      location_data: locationDataStr,
      recruitment_hires: recHires,
      recruitment_events: recEvents,
      recruitment_bonus: finalRecruitmentBonus,
      role_bonus_data: roleBonusDataStr,
      pto_caseload_full: ptoCaseloadFull,
    });

    return NextResponse.json({
      success: true,
      arrival_rate: arrivalRate,
      utilization_rate: utilizationRate,
      bonus_amount: bonusAmount,
      evals_completed: evalsCount,
      evals_with_dev_codes: evalsDevCodes,
      eval_bonus: evalBonus,
      recruitment_hires: recHires,
      recruitment_events: recEvents,
      recruitment_bonus: finalRecruitmentBonus,
      role_bonus_data: roleBonusDataStr,
    });
  } catch (error) {
    console.error("Submit error:", error);
    return NextResponse.json(
      { error: "Failed to submit" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const session = (await auth()) as SessionWithRole | null;
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { therapist_slug, week_start } = await request.json();

    if (!therapist_slug || !week_start) {
      return NextResponse.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Therapists can only delete their own submissions
    if (
      session.role === "therapist" &&
      session.therapist_slug !== therapist_slug
    ) {
      return NextResponse.json(
        { error: "You can only delete your own submissions" },
        { status: 403 }
      );
    }

    // Admin and directors can delete any submission
    await deleteSubmission(therapist_slug, week_start);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete error:", error);
    return NextResponse.json(
      { error: "Failed to delete submission" },
      { status: 500 }
    );
  }
}
