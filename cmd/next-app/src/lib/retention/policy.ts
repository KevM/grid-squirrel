// Decision 1 and 3 clocks require attested continuous intervals through asOf.
// Never infer inactivity from missing events, reporting, or a last login.
export type Activity = "active" | "unknown" | { inactiveSince: number };
export type Member = {
  key: string;
  activity: Activity;
  tesla: "connected" | "unknown" | { disconnectedSince: number };
};

export type Clock =
  | { state: "retain" | "insufficient-evidence" }
  | { state: "tracking"; since: number };

function validInterval(since: number, asOf: number): boolean {
  return Number.isSafeInteger(asOf) && Number.isFinite(new Date(asOf).getTime()) &&
    Number.isSafeInteger(since) && since >= 0 && since <= asOf &&
    Number.isFinite(deadline(since, 12));
}

export function accountClock(activity: Activity, asOf: number): Clock {
  if (activity === "active") return { state: "retain" };
  if (activity === "unknown" || !validInterval(activity.inactiveSince, asOf)) {
    return { state: "insufficient-evidence" };
  }
  return { state: "tracking", since: activity.inactiveSince };
}

export type Home = {
  members: readonly Member[];
  // Start of uninterrupted coverage for this exact, complete roster. If a
  // departing member broke continuity, current members cannot backdate it.
  rosterVerifiedSince: number | null;
};

export function homeClock(home: Home, asOf: number): Clock {
  const { members, rosterVerifiedSince } = home;
  if (members.some(m => m.tesla === "connected" || m.activity === "active")) {
    return { state: "retain" };
  }
  const keys = new Set(members.map(m => m.key.trim()));
  if (!members.length || keys.has("") || keys.size !== members.length ||
      rosterVerifiedSince === null || !validInterval(rosterVerifiedSince, asOf)) {
    return { state: "insufficient-evidence" };
  }
  let since = rosterVerifiedSince;
  for (const member of members) {
    const inactive = accountClock(member.activity, asOf);
    if (inactive.state !== "tracking" || typeof member.tesla !== "object" ||
        !validInterval(member.tesla.disconnectedSince, asOf)) {
      return { state: "insufficient-evidence" };
    }
    since = Math.max(since, inactive.since, member.tesla.disconnectedSince);
  }
  return { state: "tracking", since };
}

// Projection convention pending review: UTC calendar months, clamped to
// month end. Always calculate from the original start, even after February.
export function deadline(since: number, months: 6 | 12): number {
  const date = new Date(since);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + months + 1, 0);
  return date.setUTCDate(Math.min(day, date.getUTCDate()));
}
