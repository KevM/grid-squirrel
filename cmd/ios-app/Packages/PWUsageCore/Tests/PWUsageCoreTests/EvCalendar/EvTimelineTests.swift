import Foundation
@testable import PWUsageCore
import Testing

@Suite("Member-scoped Smart Shift timeline")
struct EvTimelineTests {
    private func fixture() throws -> Data {
        let url = try #require(Bundle.module.url(
            forResource: "ev-timeline", withExtension: "json", subdirectory: "Fixtures"))
        return try Data(contentsOf: url)
    }

    @Test func homeTemperatureIsOptionalAndDoesNotRescaleBatteryLevels() throws {
        let data = try fixture()
        let original = try JSONDecoder().decode(EvTimeline.self, from: data)
        #expect(original.points.first?.temperatureAdjusted == nil)
        let updated = try #require(String(data: data, encoding: .utf8))
            .replacingOccurrences(of: #""tripId": 1"#, with: #""tripId": 1, "temperatureAdjusted": true"#)
        let timeline = try JSONDecoder().decode(EvTimeline.self, from: Data(updated.utf8))
        #expect(timeline.points.first?.temperatureAdjusted == true)
        #expect(timeline.points.first?.afterPct == original.points.first?.afterPct)
    }

    @Test func malformedOptionDoesNotHideTheRecommendation() throws {
        let wire = try JSONSerialization.jsonObject(with: fixture())
        let body: [String: Any] = ["timeline": wire, "options": [
            ["edit": ["kind": "skip", "sessionKey": "charge-0"], "timeline": wire],
            ["invalid": "option"]
        ]]
        let data = try JSONSerialization.data(withJSONObject: body)
        let preview = try JSONDecoder().decode(EvChargePreview.self, from: data)
        #expect(preview.options.count == 1)
        #expect(preview.options.first?.timeline == preview.timeline)
    }

    @Test("One overnight session credits only elapsed charging at local midnight")
    func overnight() throws {
        let timeline = try JSONDecoder().decode(EvTimeline.self, from: fixture())
        #expect(timeline.points.map(\.kind) == [.trip, .charge])
        #expect(timeline.points.first?.tripId == 1)
        #expect(timeline.days.map(\.endPct) == [64, 80])
        #expect(timeline.sessions.first?.charge.wallKwh == 32)
        #expect(timeline.firstShortfallAt == nil)
    }

    @Test("Malformed or incompatible timelines are rejected",
          arguments: [("\"version\": 1", "\"version\": 2"), ("\"points\"", "\"missing\""), ("\"trip\"", "\"future\"")])
    func incompatible(original: String, replacement: String) throws {
        let data = try fixture()
        let json = try #require(String(data: data, encoding: .utf8))
            .replacingOccurrences(of: original, with: replacement)
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(EvTimeline.self, from: Data(json.utf8))
        }
    }

    @Test("Three home dates include each overnight charge once")
    func days() throws {
        let wire = try JSONDecoder().decode(EvTimeline.self, from: fixture())
        let days = try #require(wire.outlook)
        #expect(days.map(\.id) == ["2026-12-08", "2026-12-09", "2026-12-10"])
        #expect(days.map(\.events.count) == [2, 0, 0])
        #expect(days.map(\.low) == [48, 64, 80])
        #expect(days.map(\.end) == [64, 80, nil])
    }

    @Test("Calendar days survive both clock changes", arguments: ["2026-03-08", "2026-11-01"])
    func clockChange(day: String) throws {
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        let date = try #require(EvChargeNotificationPlanner.parseISO(day + "T09:00:00Z"))
        let dates = EvTimeline.localDays(from: date, zone: zone)
        #expect(dates.count == 3)
        let style = Date.ISO8601FormatStyle(timeZone: zone).year().month().day()
        #expect(Set(dates.map { $0.formatted(style) }).count == 3)
    }
}
