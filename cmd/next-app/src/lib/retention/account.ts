import { accountClock, type Activity } from "./policy";
import { accountReport, type HomeEvidence } from "./report";

type Cycle = { account: string; since: number };
type Event = {
  account: string;
  at: number;
  kind: "interaction" | "tesla-sync" | "battery-saver" | "trmnl" | "maintenance" | "empty-poll";
  successful: boolean;
};

export type AccountSnapshot = {
  account: string;
  verifiedFrom: number;
  through: number;
  events: readonly Event[];
  rosterComplete: boolean;
  homes: readonly { members: readonly string[] }[];
  restoration: HomeEvidence["restoration"];
  recoveryAvailable: boolean;
  notices: readonly (Cycle & {
    deadline: number;
    days: 30 | 7;
    deliveredAt: number;
    signInOffered: boolean;
    supportOffered: boolean;
  })[];
};

function validKey(key: string) {
  return typeof key === "string" && key.length > 0 && key.trim() === key;
}

// Start at the beginning of continuous evidence, even for older accounts.
function activityAt(now: number, snapshot: AccountSnapshot): Activity {
  const { account, verifiedFrom, through, events } = snapshot;
  if (!validKey(account) || through !== now ||
      accountClock({ inactiveSince: verifiedFrom }, now).state !== "tracking") return "unknown";
  let previous = verifiedFrom;
  let inactiveSince = verifiedFrom;
  for (const event of events) {
    if (!validKey(event.account) || !Number.isSafeInteger(event.at) ||
        event.at < previous || event.at > now) return "unknown";
    previous = event.at;
    if (event.account !== account) continue;
    switch (event.kind) {
      case "interaction":
        inactiveSince = event.at;
        break;
      case "tesla-sync":
      case "battery-saver":
      case "trmnl":
        if (typeof event.successful !== "boolean") return "unknown";
        if (event.successful) inactiveSince = event.at;
        break;
      case "maintenance":
      case "empty-poll":
        break;
      default:
        return "unknown";
    }
  }
  return { inactiveSince };
}

// Supply the original candidate only on a fresh, final snapshot. Never emit keys.
export function reviewAccount(now: number, snapshot: AccountSnapshot, candidate?: Cycle) {
  const base = accountReport(now, activityAt(now, snapshot), snapshot.restoration);
  const { clock, deadline } = base;
  const blockers: string[] = [];
  if (!candidate) blockers.push("final-recheck-required");
  else if (candidate.account !== snapshot.account || clock.state !== "tracking" ||
      clock.since !== candidate.since) blockers.push("cycle-changed");
  if (clock.state !== "tracking") blockers.push("activity-unknown");
  if (!base.deadlineReached) blockers.push("not-due");
  if (snapshot.restoration !== "clear") blockers.push("battery-saver-restoration-unresolved");
  if (snapshot.recoveryAvailable !== true) blockers.push("recovery-unavailable");

  const verified = snapshot.rosterComplete === true && snapshot.homes.every(({ members }) =>
    members.includes(snapshot.account) && members.every(validKey) && new Set(members).size === members.length);
  if (!verified) blockers.push("membership-unknown");
  const shared = snapshot.homes.filter(home => home.members.length > 1).length;

  const notices = deadline === null || clock.state !== "tracking" ? [] : ([30, 7] as const).map(days => {
    const scheduledAt = deadline - days * 86400000;
    const due = now >= scheduledAt;
    const delivered = due && snapshot.notices.some(n => n.account === snapshot.account &&
      n.since === clock.since && n.deadline === deadline && n.days === days &&
      n.deliveredAt === scheduledAt && n.signInOffered === true && n.supportOffered === true);
    if (due && !delivered) blockers.push(`missing-${days}-day-notice`);
    return { days, scheduledAt, due, delivered };
  });
  return {
    ...base, blockers, notices, notificationsEnabled: false,
    sharedHomesPreserved: verified ? shared : null,
    soleMemberHomes: verified ? snapshot.homes.length - shared : null,
  };
}
