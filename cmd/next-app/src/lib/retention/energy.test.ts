import { expect, it } from "vitest";
import { rehearseRetention } from "./rehearsal";
import { homeReport, type HomeEvidence } from "./report";
import type { EnergyEvent } from "./policy";

const start = Date.UTC(2025, 0, 1);
const raw = Date.UTC(2025, 6, 1);
const end = Date.UTC(2026, 0, 1);
const day = 86_400_000;
function fixture(events: EnergyEvent[], through = end): HomeEvidence {
  return {
    rosterVerifiedSince: start,
    members: [
      { key: "a", activity: { inactiveSince: start }, tesla: { disconnectedSince: start } },
      { key: "b", history: { verifiedFrom: start, through, initiallyConnected: false, events } },
    ],
    notices: [],
    restoration: "clear",
    exportReady: { raw: true, remaining: true },
  };
}

it("resets both deadlines and invalidates previous notices on useful activity by another member", () => {
  for (const kind of ["history-view", "report", "export", "connected-app-use", "useful-sync"] as const) {
    const home = fixture([{ kind, at: raw }]);
    home.notices = [{
      memberKey: "a", stage: "raw", days: 30, since: start, deadline: raw,
      deliveredAt: raw - 30 * day, exportOffered: true,
    }];
    const [first, second] = homeReport(end, home).projections;
    expect(first.deadline).toBe(end);
    expect(second.deadline).toBe(Date.UTC(2026, 6, 1));
    expect(first.notices[0].missing).toBe(2);
  }
});

it("retains on reconnect and restarts only at the subsequent disconnect", () => {
  const connect = { kind: "connect", at: raw } as const;
  expect(homeReport(end, fixture([connect])).clock.state).toBe("retain");
  const result = homeReport(end, fixture([connect, { kind: "disconnect", at: raw + day }]));
  expect(result.projections.map(p => p.deadline)).toEqual([end + day, Date.UTC(2026, 6, 2)]);
});

it("rejects stale, ambiguous, future and unclassified evidence", () => {
  for (const home of [
    fixture([], end - 1), fixture([{ kind: "unknown", at: raw }]),
    fixture([{ kind: "maintenance", at: end + 1 }]),
    fixture([{ kind: "connect", at: raw }, { kind: "disconnect", at: raw - 1 }]),
  ]) {
    expect(homeReport(end, home).clock.state).toBe("insufficient-evidence");
  }
});

it("projects raw readings alone at six months and keeps both expiries disabled at twelve", () => {
  const events: EnergyEvent[] = [
    { kind: "maintenance", at: start + day }, { kind: "failed-sync", at: start + day * 2 },
    { kind: "empty-poll", at: start + day * 3 },
  ];
  const [first, second] = homeReport(end, fixture(events)).projections;
  expect(first.scope).toEqual(["raw-tesla-readings"]);
  expect(second.scope).toContain("derived-history");
  for (const cutoff of [raw, end]) {
    const home = fixture(events, cutoff);
    home.restoration = "unknown";
    home.exportReady.remaining = false;
    const result = rehearseRetention(cutoff, [{
      accounts: [], homes: [home], archives: [], calendars: [], blockedRequests: [],
    }]);
    expect(result.coverage).toBe("complete");
    expect(result.executionEnabled).toBe(false);
    expect(result.totals).toMatchObject({
      rawDue: 1, remainingDue: Number(cutoff === end), missingNotices: cutoff === raw ? 4 : 8,
      restorationBlocked: cutoff === raw ? 1 : 2, blockedStages: cutoff === raw ? 1 : 2,
      exportBlocked: Number(cutoff === end),
    });
  }
});

it("keeps release gates closed even with every receipt and export available", () => {
  const home = fixture([]);
  home.notices = home.members.flatMap(({ key }) =>
    (["raw", "remaining"] as const).flatMap(stage => {
      const deadline = stage === "raw" ? raw : end;
      return ([30, 7] as const).map(days => ({
        memberKey: key, stage, deadline, days, since: start,
        deliveredAt: deadline - days * day, exportOffered: true,
      }));
    }));
  const report = homeReport(end, home);
  expect(report.projections.flatMap(p => p.blockers)).toEqual([]);
  expect(report.blockers).toContain("owner-release-approval-required");
  expect(report.expiryEnabled).toBe(false);
});

it("retains regardless of roster order when a connected member is known", () => {
  const home = fixture([{ kind: "connect", at: raw }]);
  const unknown = { key: "c", activity: "unknown", tesla: "unknown" } as const;
  for (const members of [[unknown, ...home.members], [...home.members, unknown]]) {
    expect(homeReport(end, { ...home, members }).clock.state).toBe("retain");
  }
});

it("rejects noncanonical roster identifiers before attributing notices", () => {
  const home = fixture([]);
  const member = { ...home.members[0], key: " a " };
  const report = homeReport(end, { ...home, members: [member] });
  expect(report.clock.state).toBe("insufficient-evidence");
  expect(report.projections).toEqual([]);
  expect(report.expiryEnabled).toBe(false);
});
