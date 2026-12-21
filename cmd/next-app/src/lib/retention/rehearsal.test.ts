import { syntheticCalendar, syntheticScan } from "./synthetic";
import { expect, it } from "vitest";
import { archiveReport, rehearseRetention } from "./rehearsal";

const now = Date.UTC(2030, 0, 1);
const week = 7 * 86_400_000;
const scan = {
  home: "removed", checkedAt: now, bucketAndPrefixMatched: true, listingComplete: true,
  writersDrained: true, objects: 0, references: 0, tombstones: 0,
};
const archive = {
  primaryDeletedAt: now - week, manifestComplete: true, deletedHomes: [scan.home],
  survivingHomes: ["survivor"], scans: [scan],
};
const page = { blockedRequests: [], accounts: [], homes: [], calendars: [], archives: [archive] };

it("requires a complete clean scan of each deleted home after commit", () => {
  for (const change of [
    { objects: 1 }, { references: 1 }, { tombstones: 1 }, { listingComplete: false },
    { bucketAndPrefixMatched: false }, { writersDrained: false }, { checkedAt: NaN },
    { checkedAt: now + 1 }, { checkedAt: now - week - 1 }, { home: "survivor" },
  ]) {
    expect(archiveReport(now, { ...archive, scans: [{ ...scan, ...change }] }).status).toBe("pending");
  }
  for (const change of [
    { manifestComplete: false }, { scans: [] }, { survivingHomes: [scan.home] },
    { deletedHomes: [scan.home, "another"], scans: [scan, scan] },
  ]) expect(archiveReport(now, { ...archive, ...change }).status).toBe("pending");
  expect(archiveReport(now, { ...archive, deletedHomes: [], scans: [] }).status).toBe("not-needed");
  expect(archiveReport(now, { ...archive, primaryDeletedAt: now + 1 }).status).toBe("insufficient-evidence");
});

it("keeps the original seven-day deadline through retries and flags late verification", () => {
  const pending = { ...archive, scans: [] };
  expect(archiveReport(now - 1, pending).escalate).toBe(false);
  expect(archiveReport(now, pending).escalate).toBe(true);
  expect(archiveReport(now + 1, archive).escalate).toBe(false);
  const late = archiveReport(now + 1, { ...archive, scans: [{ ...scan, checkedAt: now + 1 }] });
  expect(late.status).toBe("verified");
  expect(late.escalate).toBe(true);
});

it("finds ended trips without sync or active subscriptions and counts each site once", () => {
  const inventory = { complete: true, endTimes: [now - 1, now, now + 1], legacyIdentifiers: 2 };
  const snapshot = { ...page, calendars: [
    inventory, { ...inventory, endTimes: [] },
    { ...inventory, endTimes: [now + 1], legacyIdentifiers: 0 },
    { ...inventory, complete: false }, { ...inventory, endTimes: [Infinity] },
  ] };
  const result = rehearseRetention(now, [snapshot]);
  expect(result.totals.calendarsDue).toBe(2);
  expect(result.totals.endedTrips).toBe(2);
  expect(result.totals.legacyIdentifiers).toBe(4);
  expect(result.totals.insufficientEvidence).toBe(2);
  expect(JSON.stringify(result).includes(String(now))).toBe(false);
  expect(rehearseRetention(now, [snapshot]).totals.endedTrips).toBe(2);
});

it("counts overdue notices and stages without granting execution or exposing evidence", () => {
  const activity = { inactiveSince: 0 };
  const home = {
    rosterVerifiedSince: 0, members: [{ key: "private-member", activity, tesla: { disconnectedSince: 0 } }],
    restoration: "pending", exportReady: { raw: false, remaining: false }, notices: [],
  } as const;
  const result = rehearseRetention(now, [page, {
    ...page, accounts: [{ activity, restoration: "clear" }], homes: [home], archives: [],
  }]);
  expect(result.dryRun).toBe(true);
  expect(result.executionEnabled).toBe(false);
  expect(result.coverage).toBe("complete");
  expect(result.totals.accountsDue).toBe(1);
  expect(result.totals.rawDue).toBe(1);
  expect(result.totals.remainingDue).toBe(1);
  expect(result.totals.restorationBlocked).toBe(2);
  expect(result.totals.exportBlocked).toBe(2);
  expect(result.totals.blockedStages).toBe(2);
  expect(result.totals.missingNotices).toBe(4);
  expect(result.totals.archivesVerified).toBe(1);
  for (const marker of ["private-member", "removed", "survivor"]) {
    expect(JSON.stringify(result).includes(marker)).toBe(false);
  }
});

it("distinguishes missing, truncated and failed reads from a complete rehearsal", () => {
  function* failing() {
    yield page;
    throw new Error("private error");
  }
  expect(rehearseRetention(now, []).coverage).toBe("empty");
  expect(rehearseRetention(now, [page, page], 1).coverage).toBe("truncated");
  const result = rehearseRetention(now, failing());
  expect(result.coverage).toBe("failed");
  expect(result.totals.pages).toBe(1);
  expect(JSON.stringify(result).includes("private")).toBe(false);
  expect(() => rehearseRetention(NaN, [page])).toThrow("Invalid retention rehearsal bounds");
});

it("finds orphaned archive objects and ignores neighboring homes on a fresh scan", () => {
  const inventory = {
    namespace: "fixture", complete: true, writersDrained: true,
    references: [], tombstones: [], objects: ["fixture/v1/removed-other/days/year"],
  };
  const verify = (objects: string[]) => archiveReport(now, {
    ...archive, scans: [syntheticScan(scan.home, now, { ...inventory, objects })],
  });
  expect(verify([...inventory.objects, "fixture/v1/removed/days/year"]).status).toBe("pending");
  expect(verify(inventory.objects).status).toBe("verified");
});

it("rechecks a dormant site at trip end without copying personal fields", () => {
  const trips = [{ endAt: now, title: "private-title", destination: "private-place" }];
  const calendars = syntheticCalendar([{ trips, legacyIdentifiers: 0, complete: true }]);
  expect(JSON.stringify(calendars).includes("private")).toBe(false);
  const batch = [{ ...page, calendars }];
  expect(rehearseRetention(now - 1, batch).totals.calendarsDue).toBe(0);
  expect(rehearseRetention(now, batch).totals.calendarsDue).toBe(1);
  expect(trips.length).toBe(1);
});

it("uses an attested escalation deadline and leaves an unknown business calendar unresolved", () => {
  const blockedRequests = [null, now - 2, now, now + 1].map(escalateAt => ({
    blockedAt: now - 1, escalateAt,
  }));
  const { totals } = rehearseRetention(now, [{ ...page, blockedRequests }]);
  expect(totals.blockedRequests).toBe(4);
  expect(totals.blockedEscalations).toBe(1);
  expect(totals.insufficientEvidence).toBe(2);
});

it("separates due accounts with unresolved restoration from blocked home stages", () => {
  const accounts = (["pending", "unknown", "clear"] as const).map(restoration => ({
    activity: { inactiveSince: 0 }, restoration,
  }));
  const result = rehearseRetention(now, [{ ...page, accounts: [
    ...accounts, { activity: "active", restoration: "pending" },
  ] }]);
  expect(result.totals.accountsDue).toBe(3);
  expect(result.totals.accountsRestorationBlocked).toBe(2);
  expect(result.totals.restorationBlocked).toBe(0);
  expect(result.executionEnabled).toBe(false);
});
