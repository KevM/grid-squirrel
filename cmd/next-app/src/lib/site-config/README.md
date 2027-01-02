# Site configuration

[Site directory](directory.ts) owns site visibility and list queries. Use getSiteIdsForUser for session claims and access checks, summaries for names and read-only status, and full rows for site details. The ID and full reads share the same membership, suspension and archive filters.

Call [SiteRepo](../site-repo.ts) for one site or an ordered batch with tariffs. [The store](store.ts) reads site fields separately from the tariff tree so large fields travel once per site. Only token reads join the connection owner.

[The cache](cache.ts) owns request reuse, the 15-minute process cache and tagged cross-instance reads. Token reads always go to the database and never populate a cache. JSON reads skip the cross-instance cache. Ordinary single-site misses can use it, with a date-specific key after site-local midnight so scheduled tariffs take effect.

[Page recovery](page-recovery.ts) owns the uncached credential read and the single Tesla import attempt for missing configuration or history. [SiteService](../site-service.ts) checks access first and reloads the ordinary configuration for billing after recovery.

Use SiteRepo.invalidateCache after configuration changes. It clears the active request and process entries and expires the shared tag. Live status writes only patch the process entry. The [cache tests](../site-config-cache.test.ts) exercise serialization, rollover and invalidation.
