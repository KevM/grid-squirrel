import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

struct DestinationWeatherTests {
    private actor Counter {
        var count = 0
        func increment() { count += 1 }
    }

    private func stop(_ id: Int, _ start: String, latitude: Double? = 41) -> WeatherStop? {
        let trip = EvTripForecast(id: id, subscriptionId: "calendar", vehicleJobId: "car",
                                  eventUidHash: String(id), date: "2026-11-01", startAt: start,
                                  endAt: "", displayTitle: "Stop", distanceMiles: nil,
                                  estimatedWallKwh: nil, chainedFromPrevious: id > 1, excluded: false)
        let pin = EvTransientMapStop(eventUidHash: String(id), vehicleJobId: "car", date: trip.date,
                                     title: "Stop", latitude: 42, longitude: -88,
                                     weatherLocation: latitude.map { EvLatLng(latitude: $0, longitude: -87) })
        return WeatherStop(trip: trip, stops: [pin])
    }

    private func hour(_ start: String, _ symbol: String) throws -> DestinationHour {
        let date = try #require(EvTimeline.instant(start))
        return DestinationHour(start: date, symbol: symbol, condition: symbol,
                               temperature: .init(value: 8, unit: .celsius), chance: 0.4)
    }

    @MainActor @Test func attributionRecoversWithoutARequestChange() async {
        var delays: [Duration] = []
        let value = await TimelineWeather.retryAttribution(active: { true }, load: {
            guard !delays.isEmpty else { throw URLError(.notConnectedToInternet) }
            return "Apple Weather"
        }, sleep: { delays.append($0) })
        #expect(value == "Apple Weather")
        #expect(delays == [.seconds(5)])
    }

    @MainActor @Test func attributionBackoffStopsOnOptOut() async {
        var delays: [Duration] = []
        let value: String? = await TimelineWeather.retryAttribution(active: { delays.count < 9 }, load: {
            throw URLError(.notConnectedToInternet)
        }, sleep: { delays.append($0) })
        #expect(value == nil)
        #expect(delays == [5, 10, 20, 40, 80, 160, 300, 300, 300].map { Duration.seconds($0) })
    }

    @MainActor @Test func cancelledAttributionDoesNotRetry() async {
        var attempts = 0
        let value: String? = await TimelineWeather.retryAttribution(active: { true }, load: {
            attempts += 1
            throw URLError(.notConnectedToInternet)
        }, sleep: { _ in throw CancellationError() })
        #expect(value == nil)
        #expect(attempts == 1)
    }

    @Test func precipitationOnlyAppearsForNonzeroWholePercentages() {
        func visible(_ chance: Double) -> Double? {
            DestinationHour(start: .now, symbol: "cloud", condition: "Cloudy",
                            temperature: .init(value: 8, unit: .celsius), chance: chance).visiblePrecipitationChance
        }
        #expect(visible(0) == nil)
        #expect(visible(0.004) == nil)
        #expect(visible(0.005) == 0.01)
        #expect(visible(0.398) == 0.4)
        #expect(visible(1) == 1)
    }

    @Test func precipitationGlyphIsIndependentOfWindOrStormConditions() throws {
        var forecast = try hour("2026-11-01T06:00:00Z", "wind")
        forecast.precipitation = .rain
        #expect(forecast.precipitationSymbol == "drop.fill")
        forecast.precipitation = .snow
        #expect(forecast.precipitationSymbol == "snowflake")
        forecast.precipitation = .hail
        #expect(forecast.precipitationSymbol == "cloud.hail.fill")
        forecast.precipitation = .sleet
        #expect(forecast.precipitationSymbol == "cloud.sleet.fill")
        #expect(forecast.symbol == "wind")
    }

    @Test func wholeDegreesAfterLocalConversion() {
        let hour = DestinationHour(start: .now, symbol: "sun.max", condition: "Clear",
                                   temperature: .init(value: 8.6, unit: .celsius), chance: 0)
        #expect(hour.formattedTemperature(locale: Locale(identifier: "en_US")) == "47°F")
        #expect(hour.formattedTemperature(locale: Locale(identifier: "en_GB")) == "9°C")
    }

    @Test func forecastCoversThirdEveningAcrossFallBack() throws {
        let now = try #require(EvTimeline.instant("2026-10-31T00:45:00-05:00"))
        let lastEvening = try #require(EvTimeline.instant("2026-11-02T23:59:00-06:00"))
        let window = DestinationWeather.forecastWindow(now: now)
        #expect(window.start == EvTimeline.instant("2026-10-31T05:00:00Z"))
        #expect(window.end > lastEvening)
        #expect(window == DestinationWeather.forecastWindow(now: now.addingTimeInterval(300)))
    }

    @Test func repeatedLocalHourAndNearbyStops() async throws {
        let first = try #require(stop(1, "2026-11-01T01:30:00-05:00"))
        let second = try #require(stop(2, "2026-11-01T01:30:00-06:00", latitude: 41.01))
        let missing = try #require(stop(3, "2026-11-01T08:00:00Z"))
        let hours = try [hour("2026-11-01T06:00:00Z", "cloud"), hour("2026-11-01T07:00:00Z", "rain")]
        let calls = Counter()
        let service = DestinationWeather { point in
            #expect(point == first.location)
            await calls.increment()
            return hours
        }
        let result = await service.load([first, second, missing], now: first.start)
        #expect(result[first.key]?.symbol == "cloud")
        #expect(result[second.key]?.symbol == "rain")
        #expect(result[missing.key] == nil)
        _ = await service.load([first], now: first.start.addingTimeInterval(3599))
        #expect(await calls.count == 1)
        #expect(await service.refreshDelay(now: first.start.addingTimeInterval(3599)) == .seconds(1))
        _ = await service.load([first], now: second.start)
        #expect(await calls.count == 2)
    }

    @Test func noMapFallbackAndOfflineIsolation() async throws {
        let start = "2026-11-01T06:00:00Z"
        #expect(stop(1, start, latitude: nil) == nil)
        let first = try #require(stop(1, start))
        let second = try #require(stop(2, start, latitude: 43))
        let sunny = try hour(start, "sun.max")
        let service = DestinationWeather { point in
            if point == first.location { throw URLError(.notConnectedToInternet) }
            return [sunny]
        }
        let result = await service.load([first, second])
        #expect(result[first.key] == nil)
        #expect(result[second.key]?.symbol == "sun.max")
    }

    @MainActor @Test func optInIsScopedAndDefaultsOff() {
        let account = UUID().uuidString
        let key = DestinationWeatherSetting.key(account, "home")
        #expect(!UserDefaults.standard.bool(forKey: key))
        #expect(key != DestinationWeatherSetting.key(account, "other"))
        #expect(key != DestinationWeatherSetting.key("other", "home"))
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
