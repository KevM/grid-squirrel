import { expect, it } from "vitest";
import { reviewAccount, type AccountSnapshot } from "./account";

const since = Date.UTC(2024, 1, 29);
const end = Date.UTC(2025, 1, 28);
const day = 86400000;
const target = { account: "a", since };
function snapshot(through = end): AccountSnapshot {
  return {
    account: "a", verifiedFrom: since, through, events: [], rosterComplete: true,
    restoration: "clear", homes: [{ members: ["a", "b"] }, { members: ["a"] }],
    recoveryAvailable: true,
    notices: ([30, 7] as const).map(days => ({
      ...target, days, deadline: end, deliveredAt: end - days * day,
      signInOffered: true, supportOffered: true,
    })),
  };
}

it("rechecks the cycle, limits removal to sole-member homes and never enables execution", () => {
  const result = reviewAccount(end, snapshot(), target);
  expect(result.blockers).toEqual([]);
  expect(result.sharedHomesPreserved).toBe(1);
  expect(result.soleMemberHomes).toBe(1);
  expect(result.expiryEnabled).toBe(false);
  for (const change of [{ rosterComplete: false }, { homes: [{ members: ["b"] }] },
    { homes: [{ members: ["a", "a"] }] }, { through: end - 1 }, { recoveryAvailable: false },
    { restoration: "pending" as const }, { restoration: "unknown" as const }]) {
    expect(reviewAccount(end, { ...snapshot(), ...change }, target).blockers.length).toBeGreaterThan(0);
  }
  expect(reviewAccount(end, snapshot()).blockers).toContain("final-recheck-required");
});

it("resets only on attributable interaction or successful use, including at final check", () => {
  for (const kind of ["interaction", "tesla-sync", "battery-saver", "trmnl"] as const) {
    const event = { account: "a", at: end, kind, successful: true };
    const check = (account: string, successful: boolean) =>
      reviewAccount(end, { ...snapshot(), events: [{ ...event, account, successful }] }, target);
    expect(check("a", true).blockers).toContain("cycle-changed");
    expect(check("a", true).deadline).toBe(Date.UTC(2026, 1, 28));
    expect(check("b", true).deadline).toBe(end);
    expect(check("", true).deadline).toBeNull();
    expect(check("a", false).deadline).toBe(kind === "interaction" ? Date.UTC(2026, 1, 28) : end);
  }
});

it("projects both notice dates and rejects missing, late, unrelated or unusable receipts", () => {
  for (const days of [30, 7]) {
    const now = end - days * day;
    const due = (at: number) => reviewAccount(at, { ...snapshot(at), notices: [] }).notices
      .find(n => n.days === days)?.due;
    expect(due(now - 1)).toBe(false);
    expect(due(now)).toBe(true);
    for (const change of [{ deliveredAt: now + 1 }, { account: "b" }, { since: since - 1 },
      { deadline: end + 1 }, { signInOffered: false }, { supportOffered: false }]) {
      const notices = snapshot().notices.map(n => n.days === days ? { ...n, ...change } : n);
      expect(reviewAccount(end, { ...snapshot(), notices }, target).blockers).toContain(`missing-${days}-day-notice`);
    }
  }
});

it("fails closed on invalid chronology and ignores routine maintenance and empty polls", () => {
  const event = { account: "a", at: end, kind: "maintenance" as const, successful: true };
  const events = [event, { ...event, kind: "empty-poll" as const }];
  expect(reviewAccount(end, { ...snapshot(), events }, target).deadline).toBe(end);
  for (const at of [since - 1, end - 1, end + 1, NaN]) {
    expect(reviewAccount(end, { ...snapshot(), events: [event, { ...event, at }] }, target).deadline).toBeNull();
  }
  expect(reviewAccount(end, snapshot(), { ...target, account: "b" }).blockers).toContain("cycle-changed");
});
