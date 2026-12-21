import { accountClock, deadline, homeClock, type Activity, type Home } from "./policy";

type Restoration = "clear" | "pending" | "unknown";
type Stage = "raw" | "remaining";
// Policy categories only. A compact day or archive can contain both scopes.
const scopes = {
  raw: ["raw-tesla-readings"],
  remaining: ["derived-history", "savings", "bills", "summaries", "settings", "rates",
    "solar-configuration", "jobs", "other-home-data"],
} as const;

type Notice = {
  memberKey: string;
  stage: Stage;
  since: number;
  deadline: number;
  days: 30 | 7;
  deliveredAt: number;
  exportOffered: boolean;
};

export type HomeEvidence = Home & {
  restoration: Restoration;
  exportReady: Record<Stage, boolean>;
  notices: readonly Notice[];
};

function safeguards(restoration: Restoration): string[] {
  return restoration === "clear" ? [] : ["battery-saver-restoration-unresolved"];
}

// All times are epoch milliseconds. No identifiers leave these reports.
export function accountReport(asOf: number, activity: Activity, restoration: Restoration) {
  const clock = accountClock(activity, asOf);
  const due = clock.state === "tracking" ? deadline(clock.since, 12) : null;
  return {
    dryRun: true,
    expiryEnabled: false,
    clock,
    deadline: due,
    deadlineReached: due !== null && asOf >= due,
    blockers: [
      "activity-policy-unapproved",
      "advance-notice-timing-and-recovery-undefined",
      "shared-home-review-required",
      ...safeguards(restoration),
    ],
  } as const;
}

function project(home: HomeEvidence, since: number, stage: Stage, asOf: number) {
  const due = deadline(since, stage === "raw" ? 6 : 12);
  const blockers = safeguards(home.restoration);
  if (home.exportReady[stage] !== true) blockers.push("export-unavailable");
  const notices = ([30, 7] as const).map(days => {
    const scheduledAt = due - days * 86_400_000;
    // No delivery tolerance has been approved. A late or ambiguous receipt
    // cannot establish that a member received the required advance notice.
    const missing = home.members.filter(member => !home.notices.some(n =>
      n.memberKey === member.key && n.stage === stage && n.since === since &&
      n.deadline === due && n.days === days && n.deliveredAt === scheduledAt &&
      n.deliveredAt <= asOf && n.exportOffered === true
    )).length;
    if (missing && asOf >= scheduledAt) blockers.push(`missing-${days}-day-notice`);
    return { days, scheduledAt, missing, due: asOf >= scheduledAt };
  });
  return { stage, scope: scopes[stage], deadline: due, deadlineReached: asOf >= due, notices, blockers };
}

export function homeReport(asOf: number, home: HomeEvidence) {
  const clock = homeClock(home, asOf);
  return {
    dryRun: true,
    expiryEnabled: false,
    clock,
    blockers: [
      "activity-coverage-unverified",
      "storage-and-recovery-verification-required",
      "derived-history-preservation-unverified",
      "notice-and-export-verification-required",
      "owner-release-approval-required",
    ],
    projections: clock.state === "tracking"
      ? [project(home, clock.since, "raw", asOf), project(home, clock.since, "remaining", asOf)]
      : [],
  } as const;
}
