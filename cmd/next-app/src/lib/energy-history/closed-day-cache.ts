import { revalidateTag } from 'next/cache';
import { invalidateCycleRollupCache } from '../cycle-rollup-cache';
import { clearHouseholdPatternCacheForSite } from '@/features/load-planning/server/household-pattern-cache';

export function solarActualsClosedTag(siteId: string): string {
  return `solar-actuals-closed:${siteId}`;
}

export function householdPatternTag(siteId: string): string {
  return `household-pattern:${siteId}`;
}

export function invalidateClosedDayDerivedCaches(siteId: string): void {
  // The in-memory household pattern and cycle rollup sit in front of the tagged caches, so both must go too.
  clearHouseholdPatternCacheForSite(siteId);
  invalidateCycleRollupCache(siteId);
  try {
    revalidateTag(solarActualsClosedTag(siteId), { expire: 0 });
    revalidateTag(householdPatternTag(siteId), { expire: 0 });
  } catch {
    // No-op outside Next.js request/cache context (e.g. Vitest or CLI scripts).
  }
}
