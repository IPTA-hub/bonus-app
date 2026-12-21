import { NextRequest, NextResponse } from "next/server";
import { getAllSubmissions, getCustomStaffBySlug } from "@/lib/db";
import { getTherapistBySlug, customStaffRowToTherapist } from "@/lib/therapists";
import { auth, type SessionWithRole } from "@/lib/auth";
import { locationWeeklyTotals } from "@/lib/locationTotals";

// Weekly totals for the location a PCC or Equine Director is bonused on, so their own
// login can show the arrivals rate and bonus without access to anyone else's records.
export async function GET(request: NextRequest) {
  try {
    const session = (await auth()) as SessionWithRole | null;
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const slug = request.nextUrl.searchParams.get("slug");
    if (!slug) {
      return NextResponse.json({ error: "Missing slug" }, { status: 400 });
    }
    if (session.role === "therapist" && session.therapist_slug !== slug) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    let therapist = getTherapistBySlug(slug);
    if (!therapist) {
      const customRow = await getCustomStaffBySlug(slug);
      if (customRow) therapist = customStaffRowToTherapist(customRow);
    }
    const isPCC = therapist?.role === "PCC";
    const isEquineDirector = therapist?.role === "Equine" && !!therapist.directorLocation;
    if (!therapist || (!isPCC && !isEquineDirector)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const location = isPCC ? therapist.directorLocation || therapist.workLocations[0] || "Greeley" : "Farm";
    return NextResponse.json(locationWeeklyTotals(await getAllSubmissions(), location), {
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (error) {
    console.error("Location totals error:", error);
    return NextResponse.json({ error: "Failed to fetch data" }, { status: 500 });
  }
}
