import type { ArchiveCase, Snapshot } from "./rehearsal";

// Simulate a separate full listing after a sweep. A tombstone-only query
// misses orphan uploads. Use a fixed fictional namespace and no store client.
export function syntheticScan(home: string, checkedAt: number, inventory: {
  objects: readonly string[];
  references: readonly string[];
  tombstones: readonly string[];
  complete: boolean;
  writersDrained: boolean;
  namespace: string;
}): ArchiveCase["scans"][number] {
  const prefix = `fixture/v1/${home}/`;
  const count = (paths: readonly string[]) => paths.filter(path => path.startsWith(prefix)).length;
  return {
    home, checkedAt,
    bucketAndPrefixMatched: inventory.namespace === "fixture",
    listingComplete: inventory.complete,
    writersDrained: inventory.writersDrained,
    objects: count(inventory.objects),
    references: count(inventory.references),
    tombstones: count(inventory.tombstones),
  };
}

// Read only the synthetic end markers. Include dormant sites and legacy-only
// rows even if a calendar fetch would be paused, fail or return unchanged.
export function syntheticCalendar(sites: readonly {
  trips: readonly { endAt: number }[];
  legacyIdentifiers: number;
  complete: boolean;
}[]): Snapshot["calendars"] {
  return sites.map(site => ({
    complete: site.complete,
    legacyIdentifiers: site.legacyIdentifiers,
    endTimes: site.trips.map(trip => trip.endAt),
  }));
}
