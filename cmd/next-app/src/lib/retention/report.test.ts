import { expect, it } from "vitest";
import { accountReport, homeReport, type HomeEvidence } from "./report";

const start = Date.UTC(2023, 7, 31, 15);
const raw = Date.UTC(2024, 1, 29, 15);
const end = Date.UTC(2024, 7, 31, 15);
const day = 86_400_000;
const first = {
  key: "member-one",
  activity: { inactiveSince: start - day },
  tesla: { disconnectedSince: start },
};
const second = {
  key: "member-two",
  activity: { inactiveSince: start - 2 * day },
  tesla: { disconnectedSince: start - day },
};
const home: HomeEvidence = {
  members: [first, second],
  rosterVerifiedSince: start - 3 * day,
  restoration: "clear",
  exportReady: { raw: true, remaining: true },
  notices: [],
};
const report = (changes: Partial<HomeEvidence> = {}, now = end) =>
  homeReport(now, { ...home, ...changes });

it("keeps account timing separate and requires an approved advance notice policy", () => {
  const account = accountReport(end, { inactiveSince: start }, "pending");
  expect(account.deadlineReached).toBe(true);
  expect(account.expiryEnabled).toBe(false);
  expect(account.blockers).toContain("advance-notice-timing-and-recovery-undefined");
  expect(account.blockers).toContain("battery-saver-restoration-unresolved");
  expect(accountReport(end - 1, { inactiveSince: start }, "clear").deadlineReached).toBe(false);
  expect(accountReport(end, "active", "clear").deadline).toBeNull();
  expect(accountReport(end, "unknown", "clear").deadline).toBeNull();
});

it("retains shared history while any member is connected or active", () => {
  const connected = { ...second, tesla: "connected" } as const;
  expect(report({ members: [first, connected] }).projections.length).toBe(0);
  expect(report({ members: [connected] }).clock.state).toBe("retain");
  expect(report({ members: [first, { ...second, activity: "active" }] }).clock.state).toBe("retain");
});

it("uses the overlap across members and clamps each calendar deadline independently", () => {
  const [readings, remaining] = report({}, raw).projections;
  expect(readings.deadline).toBe(raw);
  expect(readings.deadlineReached).toBe(true);
  expect(remaining.deadline).toBe(end);
  expect(remaining.deadlineReached).toBe(false);
  expect(report({}, raw - 1).projections[0].deadlineReached).toBe(false);
  expect(report().projections[1].deadlineReached).toBe(true);
});

it("restarts both periods after activity, reconnection or a break in roster coverage", () => {
  for (const change of [
    { members: [first, { ...second, activity: { inactiveSince: raw } }] },
    { members: [first, { ...second, tesla: { disconnectedSince: raw } }] },
    { rosterVerifiedSince: raw },
  ]) {
    const [a, b] = report(change).projections;
    expect(a.deadline).toBe(Date.UTC(2024, 7, 29, 15));
    expect(b.deadline).toBe(Date.UTC(2025, 1, 28, 15));
  }
});

it("blocks incomplete, duplicate, unknown, invalid and future evidence", () => {
  for (const change of [
    { members: [] }, { members: [first, first] }, { rosterVerifiedSince: null },
    { members: [first, { ...second, activity: "unknown" }] },
    { members: [first, { ...second, tesla: "unknown" }] },
    { members: [{ ...first, tesla: { disconnectedSince: NaN } }] },
    { members: [{ ...first, activity: { inactiveSince: end + 1 } }] },
  ] satisfies Partial<HomeEvidence>[]) {
    expect(report(change).clock.state).toBe("insufficient-evidence");
    expect(report(change).projections.length).toBe(0);
  }
  expect(report({}, Infinity).projections.length).toBe(0);
});

it("requires both advance notices per member and stage, bound to the current period", () => {
  for (const [index, projection] of report().projections.entries()) {
    expect(projection.notices.map(n => n.days)).toEqual([30, 7]);
    for (const notice of projection.notices) {
      const at = projection.deadline - notice.days * day;
      const reason = `missing-${notice.days}-day-notice`;
      expect(report({}, at - 1).projections[index].blockers).not.toContain(reason);
      expect(report({}, at).projections[index].blockers).toContain(reason);
    }
  }
  const notices = home.members.flatMap(member => ([30, 7] as const).map(days => ({
    memberKey: member.key, stage: "raw" as const, days, since: start,
    deadline: raw, deliveredAt: raw - days * day, exportOffered: true,
  })));
  const result = report({ notices });
  expect(result.projections[0].blockers.length).toBe(0);
  expect(result.projections[1].blockers.length).toBe(2);
  expect(result.expiryEnabled).toBe(false);
  expect(result.dryRun).toBe(true);
  expect(JSON.stringify(result).includes(first.key)).toBe(false);
  for (const invalid of [
    { since: start - day }, { deadline: end }, { exportOffered: false },
    { deliveredAt: raw }, { memberKey: second.key },
  ]) {
    const changed = [{ ...notices[0], ...invalid }, ...notices.slice(1)];
    expect(report({ notices: changed }).projections[0].notices[0].missing).toBe(1);
  }
});

it("blocks both stages for unresolved Battery Saver restoration and unavailable exports", () => {
  for (const restoration of ["pending", "unknown"] as const) {
    const result = report({ restoration, exportReady: { raw: false, remaining: false } });
    for (const stage of result.projections) {
      expect(stage.blockers).toContain("battery-saver-restoration-unresolved");
      expect(stage.blockers).toContain("export-unavailable");
    }
  }
});
