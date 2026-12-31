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

    @Test("One overnight session credits only elapsed charging at local midnight")
    func overnight() throws {
        let timeline = try JSONDecoder().decode(EvTimeline.self, from: fixture())
        #expect(timeline.points.map(\.kind) == [.trip, .charge])
        #expect(timeline.points.first?.tripId == 1)
        #expect(timeline.days.map(\.endPct) == [64, 80])
        #expect(timeline.sessions.first?.charge.wallKwh == 32)
        #expect(timeline.firstShortfallAt == nil)
    }

    @Test("Malformed or incompatible timelines leave the old daily view available",
          arguments: [("\"version\": 1", "\"version\": 2"), ("\"points\"", "\"missing\""), ("\"trip\"", "\"future\"")])
    func incompatible(original: String, replacement: String) throws {
        let data = try fixture()
        let json = try #require(String(data: data, encoding: .utf8))
            .replacingOccurrences(of: original, with: replacement)
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(EvTimeline.self, from: Data(json.utf8))
        }
    }
}
