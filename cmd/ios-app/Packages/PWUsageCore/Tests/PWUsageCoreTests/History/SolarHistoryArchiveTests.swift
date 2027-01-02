import Foundation
import PWUsageCore
@testable import PWUsageHistory
import Testing

struct SolarHistoryArchiveTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "one", siteID: "shared")
    private let start = Date(timeIntervalSince1970: 1_767_225_600)

    private var readings: [SolarHistoryStoredDay] {
        [
            SolarHistoryStoredDay(dayStart: start, slots: [1, nil], load: [nil, 3], soc: [12, 13]),
            SolarHistoryStoredDay(dayStart: start.addingTimeInterval(86400), slots: [2], grid: [-3])
        ]
    }

    @Test("Packed years preserve sparse flow masks and missing values")
    func sparseRoundTrip() throws {
        let file = SolarHistoryYearFile(year: 2026, days: readings)
        let encoded = try JSONEncoder().encode(file)
        let restored = try JSONDecoder().decode(SolarHistoryYearFile.self, from: encoded)
        #expect(try restored.decodedDays() == readings)
    }

    @Test("A bad count fails before unpacking", arguments: [-1, Int.max, 0, 3])
    func invalidCount(_ count: Int) {
        var file = SolarHistoryYearFile(year: 2026, days: readings)
        file.counts[0] = count
        #expect(throws: CocoaError.self) { try file.decodedDays() }
    }

    @Test("Truncated optional data and mismatched day metadata are rejected")
    func malformedYear() {
        var file = SolarHistoryYearFile(year: 2026, days: readings)
        file.grid = nil
        #expect(throws: CocoaError.self) { try file.decodedDays() }
        file = SolarHistoryYearFile(year: 2026, days: readings)
        file.flowMask = []
        #expect(throws: CocoaError.self) { try file.decodedDays() }
        file = SolarHistoryYearFile(year: 2026, days: readings)
        file.dayStarts.removeLast()
        #expect(throws: CocoaError.self) { try file.decodedDays() }
    }

    @Test("Removal clears cache, metadata, readings and marks for only the requested account")
    func scopeRemoval() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        var archive = SolarHistoryArchive(directory: folder)
        let other = SolarForecastSiteScope(accountScopeID: "two", siteID: "shared")
        let mark = SolarHistoryYearFileMark(version: "v1", days: ["2026-01-01"])
        for home in [scope, other] {
            var state = SolarHistoryPersisted()
            state.days = readings
            state.dirtyYears = [2026]
            try archive.save(&state, scope: home)
            #expect(state.dirtyYears.isEmpty)
            try archive.record(mark, year: 2026, for: home)
        }
        try archive.remove(scope: scope)
        #expect(try archive.load(scope).days.isEmpty)
        var reopened = SolarHistoryArchive(directory: folder)
        #expect(try reopened.load(scope).days.isEmpty)
        #expect(try reopened.marks(for: scope).isEmpty)
        #expect(try reopened.load(other).days == readings)
        #expect(try reopened.marks(for: other) == [2026: mark])
    }

    @Test("Failed writes leave the caller's dirty years available for retry")
    func failedSave() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        try Data().write(to: file)
        var archive = SolarHistoryArchive(directory: file)
        var state = SolarHistoryPersisted()
        state.days = readings
        state.dirtyYears = [2026]
        #expect(throws: (any Error).self) { try archive.save(&state, scope: scope) }
        #expect(state.dirtyYears == [2026])
        #expect(try archive.load(scope).days.isEmpty)
    }
}
