import Foundation
@testable import PWUsageCore
import SolarHealthTestSupport
import Testing

/// What the health pass recomputes and what it takes from the cache.
@Suite("Solar health pass cache")
struct SolarHealthPassCacheTests {
    private static let scope = SolarForecastSiteScope(accountScopeID: "health-account", siteID: "health-site")
    private static let planes = [SolarHealthPlane.face(90, kw: 3), .face(270, kw: 3)]
    /// 2026-11-12: 2024 and 2025 are completed years, 2026 is the current one.
    private static let now = Date(timeIntervalSince1970: 1_794_000_000)

    private static func folder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("health-\(UUID().uuidString)")
    }

    private static func place(
        _ planes: [SolarHealthPlane], layout: ManualSolarLayout? = nil, site: SyntheticSolarSite? = nil
    ) throws -> SolarHealthYearFit.Place {
        let reference = try #require(SolarHealthReference(manual: layout ?? manualLayout(for: planes), detected: nil))
        let site = site ?? SyntheticSolarSite(planes: planes)
        return SolarHealthYearFit.Place(
            reference: reference, latitude: site.latitude, longitude: site.longitude, timeZone: site.timeZone)
    }

    private static func compute(
        _ samples: [(timestamp: Date, solarWh: Double)], _ place: SolarHealthYearFit.Place,
        cache: SolarHealthCache, now: Date = Self.now
    ) throws -> SolarHealthResult {
        try SolarHealthPass.compute(
            samples: samples, place: place, context: SolarHealthPass.Context(scope: scope, cache: cache, now: now),
            checkCancellation: {})
    }

    private static let compact = ProcessInfo.processInfo.environment["PWUSAGE_COMPACT_SOLAR_CACHE"] == "1"
    private static let sharedSamples: [(timestamp: Date, solarWh: Double)] = {
        // Unrelated PRs only need enough history to exercise real cache keys and disk I/O.
        // Include a late Chicago reading on June 7 that falls on June 8 in UTC.
        if compact {
            return [
                (Date(timeIntervalSince1970: 1_748_800_800), 10), // June 1, 2025
                (Date(timeIntervalSince1970: 1_749_326_400), 20), // June 7
                (Date(timeIntervalSince1970: 1_749_348_000), 15), // June 7, 21:00 CDT
                (Date(timeIntervalSince1970: 1_749_412_800), 25), // June 8
                (Date(timeIntervalSince1970: 1_775_066_400), 30) // April 1, 2026
            ]
        }
        let site = SyntheticSolarSite(planes: planes)
        return site.samples(
            from: DateComponents(year: 2025, month: 6, day: 1),
            through: DateComponents(year: 2025, month: 6, day: 14))
            + site.samples(
                from: DateComponents(year: 2026, month: 4, day: 1),
                through: DateComponents(year: 2026, month: 4, day: 14))
    }()

    private static func samples() -> [(timestamp: Date, solarWh: Double)] { sharedSamples }

    @Test func aNormalRunRecomputesOnlyTheCurrentYear() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        let first = try Self.compute(samples, place, cache: cache)
        #expect(first.recomputedYears == [2025, 2026])
        let second = try Self.compute(samples, place, cache: cache)
        #expect(second.recomputedYears == [2026])
        #expect(second.years == first.years)
    }

    @Test func snowfallInvalidatesTheCompletedYearAndExcludesTheLocalDay() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        let baseline = try Self.compute(samples, place, cache: cache)
        let snowDay = "2025-06-07"
        let firstYear = try #require(baseline.years.first)
        if !Self.compact {
            #expect(firstYear.dailyRatios.contains { $0.day == snowDay })
        }

        let context = SolarHealthPass.Context(
            scope: Self.scope, cache: cache, now: Self.now, snowDays: [snowDay])
        let result = try SolarHealthPass.compute(
            samples: samples, place: place, context: context, checkCancellation: {})
        let fitted = try #require(result.years.first)
        #expect(result.recomputedYears.contains(2025))
        #expect(fitted.key != firstYear.key)
        if Self.compact {
            // Removing both June 7 readings by hand must hit the same cached year.
            var withoutSnow = samples
            withoutSnow.removeSubrange(1 ... 2)
            let replay = try Self.compute(withoutSnow, place, cache: cache)
            #expect(replay.recomputedYears == [2026])
        } else {
            #expect(fitted.clearDays < firstYear.clearDays)
        }
        #expect(!fitted.dailyRatios.contains { $0.day == snowDay })

        let cached = try SolarHealthPass.compute(
            samples: samples, place: place, context: context, checkCancellation: {})
        #expect(cached.recomputedYears == [2026])
        #expect(cached.years == result.years)
    }

    @Test func changingTheManualLayoutRecomputesEveryYear() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        _ = try Self.compute(samples, Self.place(Self.planes), cache: cache)
        let changed = [SolarHealthPlane.face(90, kw: 3), .face(270, kw: 3.4)]
        let result = try Self.compute(samples, Self.place(changed), cache: cache)
        #expect(result.recomputedYears == [2025, 2026])
    }

    @Test func changingTheLocationRecomputesEveryYear() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        _ = try Self.compute(samples, place, cache: cache)
        let moved = SolarHealthYearFit.Place(
            reference: place.reference, latitude: place.latitude + 0.5, longitude: place.longitude,
            timeZone: place.timeZone)
        let result = try Self.compute(samples, moved, cache: cache)
        #expect(result.recomputedYears == [2025, 2026])
    }

    @Test func moreHistoryInACompletedYearRecomputesIt() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        // Loading older history fills in the first days of June 2025.
        let partial = samples.filter { $0.timestamp >= Date(timeIntervalSince1970: 1_749_100_000) }
        _ = try Self.compute(partial, place, cache: cache)
        let full = try Self.compute(samples, place, cache: cache)
        #expect(full.recomputedYears.contains(2025))
    }

    @Test func editingASampleValueInACompletedYearRecomputesIt() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        _ = try Self.compute(samples, place, cache: cache)
        var corrected = samples
        let mid = corrected.count / 4
        corrected[mid] = (corrected[mid].timestamp, corrected[mid].solarWh + 25)
        let result = try Self.compute(corrected, place, cache: cache)
        #expect(result.recomputedYears == [2025, 2026])
    }

    @Test func aDamagedCacheFileIsRecomputedNotTrusted() throws {
        let folder = Self.folder()
        let cache = SolarHealthCache(directory: folder)
        let samples = Self.samples()
        let place = try Self.place(Self.planes)
        _ = try Self.compute(samples, place, cache: cache)
        let site = folder.appendingPathComponent(Self.scope.storageHash)
        let file = site.appendingPathComponent("2025.json")
        try Data("not json".utf8).write(to: file)
        let result = try Self.compute(samples, place, cache: cache)
        #expect(result.recomputedYears.contains(2025))
        #expect(cache.year(2025, scope: Self.scope) != nil)
    }

    @Test func cachedYearsKeepShadeHorizonsThatAreInfinite() throws {
        let cache = SolarHealthCache(directory: Self.folder())
        let mask = SolarShadeMap(
            ShadeMask(horizon: [-.infinity, 12.5], hotBins: [ShadeHotBin(azimuth: 20, elevation: 5)]))
        let year = SolarHealthYear(
            year: 2024, key: "k", clearDays: 9, capacity: nil, months: [],
            shade: [SolarSeasonShade(season: .summer, map: mask, clearDays: 9)], dailyRatios: [])
        try cache.store(year, scope: Self.scope)
        #expect(cache.year(2024, scope: Self.scope) == year)
        try cache.remove(scope: Self.scope)
        #expect(cache.year(2024, scope: Self.scope) == nil)
    }

    @Test func cancellationStopsThePass() throws {
        struct Stop: Error {}
        #expect(throws: Stop.self) {
            try SolarHealthPass.compute(
                samples: Self.samples(), place: Self.place(Self.planes),
                context: SolarHealthPass.Context(
                    scope: Self.scope, cache: SolarHealthCache(directory: Self.folder()),
                    now: Self.now),
                checkCancellation: { throw Stop() })
        }
    }

    private static func reference(_ planes: [SolarHealthPlane]) throws -> SolarHealthReference {
        try #require(SolarHealthReference(manual: manualLayout(for: planes), detected: nil))
    }

    @Test func theKeyChangesWithAnyFaceOrInstallDate() throws {
        let base = try Self.reference([.face(90), .face(270)])
        #expect(base.key == (try Self.reference([.face(90), .face(270)])).key)
        #expect(base.key != (try Self.reference([.face(90), .face(270, kw: 3.5)])).key)
        #expect(base.key != (try Self.reference([.face(90), .face(271)])).key)
        let dated = manualLayout(
            for: Self.planes, installDates: [nil, Date(timeIntervalSince1970: 1_700_000_000)])
        #expect(base.key != (try #require(SolarHealthReference(manual: dated, detected: nil))).key)
    }
}
