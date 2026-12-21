// Decision 1 and 3 clocks require attested continuous intervals through asOf.
// Never infer inactivity from missing events, reporting, or a last login.
export type Activity = "active" | "unknown" | { inactiveSince: number };
type IntervalMember = {
  key: string;
  activity: Activity;
  tesla: "connected" | "unknown" | { disconnectedSince: number };
};

export type EnergyEvent = {
  at: number;
  kind: "history-view" | "report" | "export" | "connected-app-use" | "useful-sync"
    | "maintenance" | "failed-sync" | "empty-poll" | "connect" | "disconnect" | "unknown";
};

// A complete, ordered attestation for this member and home, never a sample
// of access logs. A gap requires a fresh verifiedFrom and connection state.
type History = {
  verifiedFrom: number;
  through: number;
  initiallyConnected: boolean;
  events: readonly EnergyEvent[];
};
export type Member = IntervalMember | { key: string; history: History };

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

function memberClock(member: Member, asOf: number): Clock {
  const unknown = { state: "insufficient-evidence" } as const;
  if (!("history" in member)) {
    if (member.tesla === "connected" || member.activity === "active") return { state: "retain" };
    const inactive = accountClock(member.activity, asOf);
    if (inactive.state !== "tracking" || member.tesla === "unknown" ||
        !validInterval(member.tesla.disconnectedSince, asOf)) return unknown;
    return { state: "tracking", since: Math.max(inactive.since, member.tesla.disconnectedSince) };
  }

  const { verifiedFrom, through, initiallyConnected, events } = member.history;
  if (through !== asOf || !validInterval(verifiedFrom, asOf) ||
      typeof initiallyConnected !== "boolean") return unknown;

  let connected = initiallyConnected;
  let since = verifiedFrom;
  let previous = verifiedFrom;
  for (const { at, kind } of events) {
    if (at < previous || !validInterval(at, asOf)) return unknown;
    previous = at;
    switch (kind) {
      case "connect":
        connected = true;
        break;
      case "disconnect":
        if (!connected) return unknown;
        connected = false;
        since = at;
        break;
      case "history-view":
      case "report":
      case "export":
      case "connected-app-use":
      case "useful-sync":
        since = at;
        break;
      case "maintenance":
      case "failed-sync":
      case "empty-poll":
        break;
      default:
        return unknown;
    }
  }
  return connected ? { state: "retain" } : { state: "tracking", since };
}

export function homeClock(home: Home, asOf: number): Clock {
  const { members, rosterVerifiedSince } = home;
  const clocks = members.map(member => memberClock(member, asOf));
  if (clocks.some(clock => clock.state === "retain")) return { state: "retain" };
  if (members.some(m => typeof m.key !== "string" || m.key !== m.key.trim())) {
    return { state: "insufficient-evidence" };
  }
  const keys = new Set(members.map(m => m.key));
  if (!members.length || keys.has("") || keys.size !== members.length ||
      rosterVerifiedSince === null || !validInterval(rosterVerifiedSince, asOf)) {
    return { state: "insufficient-evidence" };
  }
  let since = rosterVerifiedSince;
  for (const clock of clocks) {
    if (clock.state !== "tracking") return clock;
    since = Math.max(since, clock.since);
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
