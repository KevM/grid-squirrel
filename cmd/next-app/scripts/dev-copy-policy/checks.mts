import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
// Native Node tests load the TypeScript source directly without a build step.
const { planCopy, reviewCleanup, refreshHistory }: typeof import("./plan.mjs") =
  await import(new URL("./plan.mts", import.meta.url).href);

const target = {
  purpose: "history", marker: "dev", approved: true, isolatedStorage: true,
  egressBlocked: true, workersDisabled: true, devAccountExcluded: true,
  fresh: false, generation: 5, previousGeneration: 4,
} as const;
const migration = { ...target, purpose: "migration", previousGeneration: 0, fresh: true } as const;
const ledger = { current: true, users: [], sites: [] };
const source = {
  User: [{ id: "original-a", email: "original@example.invalid" }, { id: "original-b" }],
  Site: [{ id: "original-site", user_id: "original-a", name: "original-name" }],
  SiteMember: ["original-a", "original-b"].map(user_id => ({
    user_id, site_id: "original-site", tesla_energy_site_id: "original-" + user_id,
  })),
  EnergyDayArchive: [false, true].map((archived, i) => ({
    site_id: "original-site", day_start: i * 86400000, load_power: [42, 3],
    archived, archive_object: "original-path",
  })),
};
const start = 1000;
const deadline = start + 604800000;

test("both projections preserve shared membership and inline and archived days", () => {
  for (const destination of [target, migration]) {
    const plan = planCopy(destination, source, ledger, start);
    assert.ok(!JSON.stringify(plan).includes("original"));
    assert.ok(plan.protected && !plan.customerContact && !plan.commands);
    const { User, Site, SiteMember, EnergyDayArchive } = plan.rows;
    assert.equal(User.length, 2);
    assert.equal(Site.length, 1);
    assert.equal(SiteMember.length, 2);
    assert.equal(Site[0].user_id, User[0].id);
    assert.equal(new Set(SiteMember.map(m => m.tesla_energy_site_id)).size, 2);
    SiteMember.forEach((m, i) => {
      assert.equal(m.user_id, User[i].id);
      assert.equal(m.site_id, Site[0].id);
      assert.equal(m.commands_denied_at, start);
    });
    assert.equal(EnergyDayArchive.length, 2);
    assert.ok(EnergyDayArchive.every(d => d.site_id === Site[0].id));
    assert.equal(EnergyDayArchive[0].load_power?.[0], 42);
    assert.equal(EnergyDayArchive[1].archive_object, plan.objects[0].key);
    assert.equal(plan.objects[0].load_power[1], 3);
    assert.ok(plan.objects[0].load_power !== source.EnergyDayArchive[1].load_power);
  }
});

test("projected keys match the repository migration definitions", () => {
  function sql(name: string) {
    return readFileSync(new URL("../../db-migrations/" + name + ".sql", import.meta.url), "utf8");
  }
  const member = sql("20261109135834_add_site_member").split('CREATE TABLE IF NOT EXISTS "SiteMember" (')[1].split(");")[0];
  const day = sql("20261007093013_compact_energy_history").split('CREATE TABLE "EnergyDayArchive" (')[1].split(");")[0];
  assert.ok(member.includes("PRIMARY KEY (site_id, user_id)"));
  assert.ok(member.includes('REFERENCES "User"(id)'));
  assert.ok(member.includes("tesla_energy_site_id TEXT NOT NULL UNIQUE"));
  assert.ok([member, day].every(table => table.includes('REFERENCES "Site"(id)')));
  assert.ok(/PRIMARY KEY\s*\(site_id,\s*day_start\)/i.test(day));
});

test("reject unproven isolation, stale refresh, stale deletions or reused migration storage", () => {
  for (const key of ["marker", "approved", "isolatedStorage", "egressBlocked", "workersDisabled", "devAccountExcluded"]) {
    assert.throws(() => planCopy({ ...target, [key]: undefined }, source, ledger, start));
  }
  assert.throws(() => planCopy({ ...target, generation: 4 }, source, ledger, start));
  assert.throws(() => planCopy(target, source, { ...ledger, current: false }, start));
  assert.throws(() => planCopy({ ...migration, fresh: false }, source, ledger, start));
  assert.throws(() => planCopy({ ...migration, previousGeneration: 1 }, source, ledger, start));
});

test("reject broken or duplicate relationships and arbitrary sample data", () => {
  for (const change of [
    { User: [] }, { Site: [] }, { User: source.User.concat(source.User) },
    { SiteMember: source.SiteMember.concat(source.SiteMember) },
    { EnergyDayArchive: source.EnergyDayArchive.concat(source.EnergyDayArchive) },
    { EnergyDayArchive: [{ ...source.EnergyDayArchive[0], load_power: [NaN] }] },
  ]) assert.throws(() => planCopy(target, { ...source, ...change }, ledger, start));
});

test("tombstones suppress replay and retire both old storage groups", () => {
  for (const change of [{ users: ["original-a"] }, { users: ["original-b"] }, { sites: ["original-site"] }]) {
    const plan = planCopy(target, source, { ...ledger, ...change }, start);
    assert.equal(plan.rows.User.length, change.users ? 1 : 2);
    assert.equal(plan.rows.Site.length + plan.rows.SiteMember.length +
      plan.rows.EnergyDayArchive.length + plan.objects.length, 0);
    assert.deepEqual(plan.retireAfterSwap, ["history-4/rows", "history-4/objects"]);
  }
});

test("require separate absence evidence within seven days of creation", () => {
  const plan = planCopy(migration, source, ledger, start);
  const history = planCopy(target, source, ledger, start);
  assert.deepEqual(history.temporary.map(a => a.id), ["history-5/dump"]);
  assert.deepEqual(plan.temporary.map(a => a.id), ["migration-5/dump", "migration-5/rows", "migration-5/objects"]);
  assert.ok(plan.temporary.every(a => a.expiresAt === deadline));
  assert.ok(reviewCleanup(plan, deadline - 1, new Map()).every(a => a.status === "pending"));
  assert.ok(reviewCleanup(plan, deadline, new Map()).every(a => a.status === "overdue"));
  const evidence = new Map([["migration-5/dump", deadline], ["migration-5/rows", deadline + 1]]);
  assert.deepEqual(reviewCleanup(plan, deadline + 1, evidence).map(a => a.status), ["verified", "late", "overdue"]);
  assert.throws(() => reviewCleanup(plan, start, evidence));
});

test("a full refresh leaves independent Dev access and new readings intact", () => {
  const live = { authorized: true, readings: [7] };
  const first = planCopy({ ...target, previousGeneration: 0, generation: 4 }, source, ledger, start);
  let store = { live, imported: first };
  const replacement = planCopy(target, source, { ...ledger, sites: ["original-site"] }, start + 1);
  store.live.readings.push(8);
  assert.equal(store.imported.generation, replacement.previousGeneration);
  assert.throws(() => refreshHistory(store, planCopy(migration, source, ledger, start)));
  store = refreshHistory(store, replacement);
  assert.throws(() => refreshHistory(store, replacement));
  assert.ok(store.live === live && store.live.authorized);
  assert.equal(store.live.readings.at(-1), 8);
  assert.equal(store.imported.objects.length, 0);
  assert.ok(first.objects[0].key.startsWith("history-4/objects/"));
});
