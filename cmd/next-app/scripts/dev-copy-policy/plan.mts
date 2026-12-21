// Offline projection only. Inputs are decoded, credential-free staging records.
// The Dev account, its authorization and live readings live outside both targets.
type Purpose = "history" | "migration";
type Target = {
  purpose: Purpose;
  marker: "dev";
  approved: boolean;
  isolatedStorage: boolean;
  egressBlocked: boolean;
  workersDisabled: boolean;
  devAccountExcluded: boolean;
  fresh: boolean;
  generation: number;
  previousGeneration: number;
};

export type Snapshot = {
  revision: number;
  User: { id: string }[];
  Site: { id: string; user_id: string | null }[];
  SiteMember: { site_id: string; user_id: string }[];
  EnergyDayArchive: {
    site_id: string;
    day_start: number; // milliseconds since epoch
    load_power: number[];
    archived: boolean;
  }[];
};

type Deletions = {
  revision: number;
  current: boolean;
  users: string[];
  sites: string[];
};

function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsafe development copy or invalid snapshot");
}

function validId(id: string) {
  requireSafe(typeof id === "string" && id.length > 0 && id === id.trim() && !id.includes("\0"));
  return id;
}

function unique(ids: string[]) {
  const set = new Set(ids.map(validId));
  requireSafe(set.size === ids.length);
  return set;
}

// Replace the entire imported partition, including its object namespace. Never
// merge on email, provider ID or a key in the independently managed live tables.
export function planCopy(target: Target, source: Snapshot, deleted: Deletions, createdAt: number) {
  const { purpose, generation, previousGeneration } = target;
  requireSafe(target.marker === "dev" && target.approved === true &&
    target.isolatedStorage === true && target.egressBlocked === true &&
    target.workersDisabled === true && target.devAccountExcluded === true &&
    deleted.current === true);
  requireSafe(Number.isSafeInteger(previousGeneration) && previousGeneration >= 0 &&
    Number.isSafeInteger(generation) && generation > previousGeneration);
  requireSafe(purpose === "history" ||
    (purpose === "migration" && target.fresh === true && previousGeneration === 0));
  const expiresAt = createdAt + 7 * 86_400_000;
  requireSafe(Number.isSafeInteger(createdAt) && createdAt >= 0 && Number.isSafeInteger(expiresAt));

  requireSafe(Number.isSafeInteger(source.revision) && source.revision >= 0 &&
    Number.isSafeInteger(deleted.revision) && deleted.revision >= 0);
  const users = unique(source.User.map(row => row.id));
  const sites = unique(source.Site.map(row => row.id));
  const removedUsers = unique(deleted.users);
  const removedSites = unique(deleted.sites);
  for (const site of source.Site) {
    if (site.user_id !== null) {
      requireSafe(users.has(site.user_id));
      if (removedUsers.has(site.user_id)) removedSites.add(site.id);
    }
  }
  // Conservatively suppress the whole household even for a deleted co-member.
  const memberships = new Set<string>();
  for (const { site_id, user_id } of source.SiteMember) {
    const key = JSON.stringify([site_id, user_id]);
    requireSafe(users.has(user_id) && sites.has(site_id) && !memberships.has(key));
    memberships.add(key);
    if (removedUsers.has(user_id)) removedSites.add(site_id);
  }

  for (const site of source.Site) {
    if (!removedSites.has(site.id)) {
      requireSafe(site.user_id !== null && memberships.has(JSON.stringify([site.id, site.user_id])));
    }
  }

  const prefix = `${purpose}-${generation}`;
  function remap(ids: Set<string>, removed: Set<string>, kind: string) {
    return new Map([...ids].filter(id => !removed.has(id))
      .map((id, i) => [id, `${prefix}-${kind}-${i}`]));
  }
  const userIds = remap(users, removedUsers, "user");
  const siteIds = remap(sites, removedSites, "site");
  const User = [...userIds.values()].map(id => ({ id, display_name: null, is_active: false, roles: [], email: `${id}@example.invalid` }));
  const Site = source.Site.filter(row => siteIds.has(row.id)).map(row => ({
    id: siteIds.get(row.id)!, name: "Development home",
    user_id: row.user_id === null ? null : userIds.get(row.user_id)!,
  }));
  const SiteMember = source.SiteMember.filter(row => siteIds.has(row.site_id)).map((row, i) => ({
    site_id: siteIds.get(row.site_id)!,
    user_id: userIds.get(row.user_id)!,
    tesla_energy_site_id: `${prefix}-member-${i}`,
    commands_denied_at: createdAt,
  }));

  const days = new Set<string>();
  const objects: { key: string; load_power: number[] }[] = [];
  const EnergyDayArchive = source.EnergyDayArchive.flatMap(row => {
    requireSafe(sites.has(row.site_id));
    const site_id = siteIds.get(row.site_id);
    if (!site_id) return [];
    const day_start = row.day_start;
    const key = `${prefix}/objects/${site_id}/${day_start}`;
    requireSafe(Number.isSafeInteger(day_start) && !days.has(key) &&
      typeof row.archived === "boolean" && Array.isArray(row.load_power));
    days.add(key);
    const samples = Array.from(row.load_power);
    requireSafe(samples.every(Number.isFinite));
    if (row.archived) objects.push({ key, load_power: samples });
    return [{ site_id, day_start, archive_object: row.archived ? key : null,
      load_power: row.archived ? null : samples }];
  });

  const temporary = ["dump", "rows", "objects"];
  return {
    purpose, generation, previousGeneration, createdAt, expiresAt,
    sourceRevision: source.revision, deletionRevision: deleted.revision,
    protected: true, commands: false, customerContact: false,
    retireAfterSwap: previousGeneration === 0 ? [] : [
      `history-${previousGeneration}/rows`, `history-${previousGeneration}/objects`,
    ],
    rows: { User, Site, SiteMember, EnergyDayArchive }, objects,
    temporary: temporary.map(kind => ({ id: `${prefix}/${kind}`, createdAt, expiresAt })),
  } as const;
}

// Read-only reconciliation. Require independent absence evidence for every
// artifact group, including an empty object prefix. A late check stays late.
export function reviewCleanup(plan: ReturnType<typeof planCopy>, now: number,
  absentAt: ReadonlyMap<string, number>) {
  requireSafe(Number.isSafeInteger(now));
  return plan.temporary.map(({ id, createdAt, expiresAt }) => {
    requireSafe(now >= createdAt);
    const checked = absentAt.get(id);
    if (checked === undefined) return { id, status: now >= expiresAt ? "overdue" : "pending" };
    requireSafe(Number.isSafeInteger(checked) && checked >= createdAt && checked <= now);
    return { id, status: checked <= expiresAt ? "verified" : "late" };
  });
}

// Read the authoritative revisions under the same lock as publication. A
// deletion during staging invalidates the entire candidate, objects included.
export function assertUsable(plan: ReturnType<typeof planCopy>,
  fence: { now: number; deletionCurrent: boolean; sourceRevision: number; deletionRevision: number }) {
  requireSafe(fence.deletionCurrent === true && Number.isSafeInteger(fence.now) && fence.now >= plan.createdAt &&
    fence.now < plan.expiresAt && fence.sourceRevision === plan.sourceRevision &&
    fence.deletionRevision === plan.deletionRevision);
}

// The storage adapter must perform this generation check and swap atomically.
// Only the imported partition is writable. Live state is opaque to the planner.
export function refreshHistory<Live>(
  current: { live: Live; imported: ReturnType<typeof planCopy> | null },
  next: ReturnType<typeof planCopy>,
  fence: Parameters<typeof assertUsable>[1],
) {
  assertUsable(next, fence);
  const prior = current.imported;
  requireSafe(next.purpose === "history" && next.previousGeneration === (prior?.generation ?? 0));
  if (prior) requireSafe(prior.purpose === "history" && "publishedAt" in prior &&
    next.sourceRevision >= prior.sourceRevision && next.deletionRevision >= prior.deletionRevision &&
    next.createdAt >= prior.createdAt);
  // Only the committed swap transfers rows and objects out of temporary cleanup.
  return { live: current.live, imported: { ...next, publishedAt: fence.now,
    temporary: next.temporary.filter(item => item.id.endsWith("/dump")) } };
}

// Withhold the whole partition until rebuilt if a deletion occurred. Do not
// impose the temporary staging deadline on the published history itself.
export function assertReadable(imported: ReturnType<typeof planCopy>,
  ledger: Pick<Deletions, "current" | "revision"> & { publishedGeneration: number; now: number }) {
  requireSafe("publishedAt" in imported && typeof imported.publishedAt === "number" &&
    Number.isSafeInteger(imported.publishedAt) && imported.publishedAt >= imported.createdAt &&
    imported.publishedAt < imported.expiresAt && Number.isSafeInteger(ledger.now) && imported.publishedAt <= ledger.now &&
    ledger.publishedGeneration === imported.generation && imported.purpose === "history" && ledger.current === true &&
    imported.deletionRevision === ledger.revision);
}

export function reviewRetirement(plan: ReturnType<typeof planCopy>, swappedAt: number,
  now: number, absentAt: ReadonlyMap<string, number>) {
  requireSafe(plan.purpose === "history" && Number.isSafeInteger(swappedAt) &&
    swappedAt >= plan.createdAt && swappedAt < plan.expiresAt &&
    Number.isSafeInteger(now) && now >= swappedAt);
  return plan.retireAfterSwap.filter(id => {
    const checked = absentAt.get(id);
    if (checked === undefined) return true;
    requireSafe(Number.isSafeInteger(checked) && checked >= swappedAt && checked <= now);
    return false;
  });
}
