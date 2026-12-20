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
  current: boolean;
  users: string[];
  sites: string[];
};

function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsafe development copy or invalid snapshot");
}

function validId(id: string) {
  requireSafe(typeof id === "string" && id.trim().length > 0);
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

  const prefix = `${purpose}-${generation}`;
  function remap(ids: Set<string>, removed: Set<string>, kind: string) {
    return new Map([...ids].filter(id => !removed.has(id))
      .map((id, i) => [id, `${prefix}-${kind}-${i}`]));
  }
  const userIds = remap(users, removedUsers, "user");
  const siteIds = remap(sites, removedSites, "site");
  const User = [...userIds.values()].map(id => ({ id, email: `${id}@example.invalid` }));
  const Site = source.Site.filter(row => siteIds.has(row.id)).map(row => ({
    id: siteIds.get(row.id)!,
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

  const temporary = purpose === "migration" ? ["dump", "rows", "objects"] : ["dump"];
  return {
    purpose, generation, previousGeneration,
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

// The storage adapter must perform this generation check and swap atomically.
// Only the imported partition is writable. Live state is opaque to the planner.
export function refreshHistory<Live>(
  current: { live: Live; imported: ReturnType<typeof planCopy> },
  next: ReturnType<typeof planCopy>,
) {
  requireSafe(current.imported.purpose === "history" && next.purpose === "history" &&
    current.imported.generation === next.previousGeneration);
  return { live: current.live, imported: next };
}
