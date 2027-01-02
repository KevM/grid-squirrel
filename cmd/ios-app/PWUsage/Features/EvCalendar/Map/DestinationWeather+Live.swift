import CoreLocation
import PWUsageCore
import WeatherKit

extension DestinationWeather {
    static func hourly(_ point: EvLatLng) async throws -> [DestinationHour] {
        let place = CLLocation(latitude: point.latitude, longitude: point.longitude)
        let window = forecastWindow(now: .now)
        let hours = try await WeatherService.shared.weather(
            for: place, including: .hourly(startDate: window.start, endDate: window.end))
        return hours.map {
            DestinationHour(start: $0.date, symbol: $0.symbolName, condition: $0.condition.description,
                            temperature: $0.temperature, chance: $0.precipitationChance,
                            precipitation: .init($0.precipitation),
                            precipitationName: $0.precipitation == .none
                                ? "precipitation" : $0.precipitation.description)
        }
    }
}

extension DestinationHour.Precipitation {
    init(_ value: WeatherKit.Precipitation) {
        switch value {
        case .rain: self = .rain
        case .snow: self = .snow
        case .sleet: self = .sleet
        case .mixed: self = .mixed
        case .hail: self = .hail
        case .none: self = .none
        @unknown default: self = .none
        }
    }
}
