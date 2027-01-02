import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

struct TripWeatherRenderingTests {
    private func hour(_ start: String, _ symbol: String) throws -> DestinationHour {
        let date = try #require(EvTimeline.instant(start))
        return DestinationHour(start: date, symbol: symbol, condition: symbol,
                               temperature: .init(value: 8, unit: .celsius), chance: 0.4)
    }

    #if DEBUG
        @MainActor @Test func mapEventSummaryFitsWithoutTimelineData() throws {
            let ready = TimelineExample.busy.ready
            let trip = try #require(ready.editor.trips.first)
            let rain = try hour("2026-11-01T06:00:00Z", "cloud.bolt.rain")
            let summary = TripEventSummary(trip: trip, point: nil, minimum: 20)
                .environment(\.tripWeather, [trip.stableKey: rain])
                .frame(width: 250)
            let image = try #require(ImageRenderer(content: summary).cgImage)
            #expect(image.width == 250)
            #expect(image.height > 0 && image.height < 160)
        }

        @MainActor @Test(arguments: [215, 380])
        func collapsedWeatherLayout(width: Int) throws {
            let ready = TimelineExample.busy.ready
            let trip = try #require(ready.editor.trips.first)
            let point = try #require(ready.wire.points.first { $0.tripId == trip.id })
            let card = SmartShiftTripCard(trip: trip, editor: ready.editor, point: point,
                                          minimum: 20, preview: nil, expanded: false,
                                          chain: TimelineTripChain(trip: trip, ordered: ready.editor.trips),
                                          first: true, last: true, toggle: {})
            let cloudy = try hour("2026-11-01T06:00:00Z", "cloud.rain")
            for scheme in [ColorScheme.light, .dark] {
                for size in [DynamicTypeSize.large, .accessibility2] {
                    func height(_ show: Bool) throws -> Int {
                        let view = card.environment(\.tripWeather, show ? [trip.stableKey: cloudy] : [:])
                            .environment(\.colorScheme, scheme)
                            .environment(\.dynamicTypeSize, size)
                            .frame(width: CGFloat(width))
                        return try #require(ImageRenderer(content: view).cgImage).height
                    }
                    let baseline = try height(false)
                    let withWeather = try height(true)
                    if size.isAccessibilitySize && width == 215 {
                        #expect(withWeather >= baseline)
                    } else {
                        #expect(withWeather == baseline)
                    }
                }
            }
        }
    #endif
}
