import CoreLocation
import PWUsageCore
import WeatherKit

struct DestinationHour: Sendable {
    let start: Date
    let symbol: String
    let condition: String
    let temperature: Measurement<UnitTemperature>
    let chance: Double
    var precipitation: Precipitation = .none

    var precipitationSymbol: String {
        switch precipitation {
        case .snow: "snowflake"
        case .hail: "cloud.hail.fill"
        case .sleet, .mixed: "cloud.sleet.fill"
        case .rain, .none: "drop.fill"
        @unknown default: "drop.fill"
        }
    }

    func contains(_ instant: Date) -> Bool {
        start <= instant && instant.timeIntervalSince(start) < 3600
    }
}

struct WeatherStop: Equatable {
    let key: String
    let start: Date
    let location: EvLatLng

    init?(trip: EvTripForecast, stops: [EvTransientMapStop]) {
        guard !trip.excluded, trip.skipReason == nil,
              let start = EvTimeline.instant(trip.startAt),
              let location = stops.first(where: { $0.id == trip.stableKey })?.weatherLocation else { return nil }
        key = trip.stableKey
        self.start = start
        self.location = location
    }
}

/// One cache per timeline session. The network boundary accepts only a rounded location.
actor DestinationWeather {
    typealias Fetch = @Sendable (EvLatLng) async throws -> [DestinationHour]
    private let fetch: Fetch
    private struct Forecast {
        let location: CLLocation
        let expires: Date
        let hours: [DestinationHour]
    }

    private var forecasts: [Forecast] = []

    init(fetch: @escaping Fetch = DestinationWeather.hourly) {
        self.fetch = fetch
    }

    // Cover the current hour and three local days, including a fall-back hour.
    // Use a fixed window so no appointment times go to WeatherKit.
    static func forecastWindow(now: Date) -> DateInterval {
        let start = Date(timeIntervalSince1970: (now.timeIntervalSince1970 / 3600).rounded(.down) * 3600)
        return DateInterval(start: start, duration: 75 * 3600)
    }

    private static func hourly(_ point: EvLatLng) async throws -> [DestinationHour] {
        let place = CLLocation(latitude: point.latitude, longitude: point.longitude)
        let window = forecastWindow(now: .now)
        let hours = try await WeatherService.shared.weather(
            for: place, including: .hourly(startDate: window.start, endDate: window.end))
        return hours.map {
            DestinationHour(start: $0.date, symbol: $0.symbolName, condition: $0.condition.description,
                            temperature: $0.temperature, chance: $0.precipitationChance,
                            precipitation: $0.precipitation)
        }
    }

    // A folded day can reopen near the end of a cached forecast’s lifetime.
    // Refresh at its original expiry, even if the set of visible trips changes.
    func refreshDelay(now: Date = .now) -> Duration {
        let seconds = forecasts.map { $0.expires.timeIntervalSince(now) }.min() ?? 300
        return .seconds(max(1, min(seconds, 3600)))
    }

    func load(_ stops: [WeatherStop], now: Date = .now) async -> [String: DestinationHour] {
        forecasts.removeAll { $0.expires <= now }
        var result: [String: DestinationHour] = [:]
        var failed: [CLLocation] = []
        for stop in stops {
            guard !Task.isCancelled else { return [:] }
            let place = CLLocation(latitude: stop.location.latitude, longitude: stop.location.longitude)
            if failed.contains(where: { $0.distance(from: place) < 1500 }) { continue }
            if !forecasts.contains(where: { $0.location.distance(from: place) < 1500 }) {
                do {
                    let hours = try await fetch(stop.location)
                    guard !Task.isCancelled else { return [:] }
                    forecasts.append(Forecast(location: place, expires: now.addingTimeInterval(3600), hours: hours))
                } catch {
                    failed.append(place)
                    continue
                }
            }
            let forecast = forecasts.first { $0.location.distance(from: place) < 1500 }
            result[stop.key] = forecast?.hours.first { $0.contains(stop.start) }
        }
        return result
    }
}
