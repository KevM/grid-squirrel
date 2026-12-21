import type { Activity } from "./policy";
import { accountReport, homeReport, type HomeEvidence } from "./report";

const week = 7 * 86_400_000;

function instant(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

// One committed deletion and its complete dropped-home manifest. Surviving
// homes must never participate in the object scan.
export type ArchiveCase = {
  primaryDeletedAt: number;
  manifestComplete: boolean;
  deletedHomes: readonly string[];
  survivingHomes: readonly string[];
  scans: readonly {
    home: string;
    checkedAt: number;
    bucketAndPrefixMatched: boolean;
    listingComplete: boolean;
    writersDrained: boolean;
    objects: number;
    references: number;
    tombstones: number;
  }[];
};

export function archiveReport(asOf: number, evidence: ArchiveCase) {
  const { primaryDeletedAt, deletedHomes, survivingHomes, scans } = evidence;
  const deadline = primaryDeletedAt + week;
  if (!instant(asOf) || !instant(primaryDeletedAt) || primaryDeletedAt > asOf || !instant(deadline)) {
    return { status: "insufficient-evidence", deadline: null, escalate: true } as const;
  }
  const pending = { status: "pending", deadline, escalate: asOf >= deadline } as const;
  const homes = [...deletedHomes, ...survivingHomes];
  if (evidence.manifestComplete !== true || homes.some(h => !h || h.trim() !== h || h.includes("/")) ||
      new Set(homes).size !== homes.length || scans.length !== deletedHomes.length) return pending;
  if (!deletedHomes.length) return { status: "not-needed", deadline: null, escalate: false } as const;

  const remaining = new Set(deletedHomes);
  let verifiedAt = primaryDeletedAt;
  for (const scan of scans) {
    if (!remaining.delete(scan.home) || !instant(scan.checkedAt) ||
        scan.checkedAt < primaryDeletedAt || scan.checkedAt > asOf ||
        scan.bucketAndPrefixMatched !== true || scan.listingComplete !== true ||
        scan.writersDrained !== true || scan.objects !== 0 ||
        scan.references !== 0 || scan.tombstones !== 0) return pending;
    verifiedAt = Math.max(verifiedAt, scan.checkedAt);
  }
  return { status: "verified", deadline, escalate: verifiedAt > deadline } as const;
}

// One site per snapshot, including sites without active subscriptions.
// A future worker must recheck under the calendar lock and fold energy via
// pruneFinishedTrips. Never extract trip details or plan independent row deletes.
type CalendarInventory = {
  complete: boolean;
  endTimes: readonly number[];
  legacyIdentifiers: number;
};

export function calendarReport(asOf: number, inventory: CalendarInventory) {
  const { endTimes, legacyIdentifiers } = inventory;
  if (!instant(asOf) || inventory.complete !== true || !Number.isSafeInteger(legacyIdentifiers) ||
      legacyIdentifiers < 0) return { status: "insufficient-evidence" } as const;
  let ended = 0;
  for (const end of endTimes) {
    if (!instant(end)) return { status: "insufficient-evidence" } as const;
    if (end <= asOf) ended++;
  }
  return {
    status: ended || legacyIdentifiers ? "reconcile" : "clear",
    ended,
    legacyIdentifiers,
  } as const;
}

export type Snapshot = {
  accounts: readonly { activity: Activity; restoration: HomeEvidence["restoration"] }[];
  homes: readonly HomeEvidence[];
  // No default business calendar. Supply a separately attested deadline.
  blockedRequests: readonly { blockedAt: number; escalateAt: number | null }[];
  archives: readonly ArchiveCase[];
  calendars: readonly CalendarInventory[];
};

// In-memory adapter only. Each page shares a single cutoff. Reports contain
// counts, never member references, home references, trip times or raw errors.
export function rehearseRetention(asOf: number, pages: Iterable<Snapshot>, maxPages = 100) {
  if (!instant(asOf) || !Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error("Invalid retention rehearsal bounds");
  }
  const totals = {
    blockedRequests: 0, blockedEscalations: 0,
    pages: 0, insufficientEvidence: 0, accountsDue: 0, accountsRestorationBlocked: 0, rawDue: 0, remainingDue: 0,
    missingNotices: 0, restorationBlocked: 0, exportBlocked: 0, blockedStages: 0, archivesPending: 0, archivesVerified: 0,
    archivesNotNeeded: 0, archiveEscalations: 0, calendarsDue: 0, endedTrips: 0,
    legacyIdentifiers: 0,
  };
  const result = { dryRun: true, executionEnabled: false, totals } as const;
  try {
    for (const page of pages) {
      if (totals.pages >= maxPages) return { ...result, coverage: "truncated" } as const;
      const next = { ...totals };
      for (const account of page.accounts) {
        const report = accountReport(asOf, account.activity, account.restoration);
        if (report.clock.state === "insufficient-evidence") next.insufficientEvidence++;
        if (report.deadlineReached) {
          next.accountsDue++;
          if (report.blockers.includes("battery-saver-restoration-unresolved")) next.accountsRestorationBlocked++;
        }
      }
      for (const home of page.homes) {
        const report = homeReport(asOf, home);
        if (report.clock.state === "insufficient-evidence") next.insufficientEvidence++;
        for (const stage of report.projections) {
          for (const notice of stage.notices) {
            if (notice.due) next.missingNotices += notice.missing;
          }
          if (!stage.deadlineReached) continue;
          if (stage.stage === "raw") next.rawDue++;
          else next.remainingDue++;
          if (stage.blockers.includes("battery-saver-restoration-unresolved")) next.restorationBlocked++;
          if (stage.blockers.includes("export-unavailable")) next.exportBlocked++;
          if (stage.blockers.length || report.blockers.length) next.blockedStages++;
        }
      }
      for (const { blockedAt, escalateAt } of page.blockedRequests) {
        next.blockedRequests++;
        if (!instant(blockedAt) || blockedAt > asOf || escalateAt === null ||
            !instant(escalateAt) || escalateAt <= blockedAt) {
          next.insufficientEvidence++;
        } else if (asOf >= escalateAt) {
          next.blockedEscalations++;
        }
      }
      for (const archive of page.archives) {
        const report = archiveReport(asOf, archive);
        if (report.escalate) next.archiveEscalations++;
        if (report.status === "verified") next.archivesVerified++;
        else if (report.status === "not-needed") next.archivesNotNeeded++;
        else {
          next.archivesPending++;
          if (report.status === "insufficient-evidence") next.insufficientEvidence++;
        }
      }
      for (const calendar of page.calendars) {
        const report = calendarReport(asOf, calendar);
        if (report.status === "insufficient-evidence") next.insufficientEvidence++;
        if (report.status === "reconcile") {
          next.calendarsDue++;
          next.endedTrips += report.ended;
          next.legacyIdentifiers += report.legacyIdentifiers;
        }
      }
      next.pages++;
      Object.assign(totals, next);
    }
  } catch {
    return { ...result, coverage: "failed" } as const;
  }
  return { ...result, coverage: totals.pages ? "complete" : "empty" } as const;
}
