import Foundation
import Observation
import PWUsageCore

struct TripWeatherRequest: Equatable {
    let scope: String
    let generation: Int
    let stops: [WeatherStop]

    static func key(_ account: String, _ site: String) -> String {
        "destinationWeather.\(account).\(site)"
    }

    init(account: String?, site: String, generation: Int, isDemo: Bool,
         trips: [EvTripForecast], stops: [EvTransientMapStop]) {
        scope = Self.key(account ?? "", site)
        self.generation = generation
        self.stops = account == nil || isDemo ? [] : trips.compactMap { WeatherStop(trip: $0, stops: stops) }
    }

    func active(enabled: Bool, current: Bool) -> Self? {
        enabled && current && !stops.isEmpty ? self : nil
    }
}

/// A request may change as a day folds, while its account and forecast cache stay the same.
@MainActor
@Observable
final class TripWeatherSession<Attribution> {
    private let fetch: DestinationWeather.Fetch
    @ObservationIgnored private var service: DestinationWeather?
    @ObservationIgnored private var revision = 0
    private var loaded: TripWeatherRequest?
    private var hours: [String: DestinationHour] = [:]
    private(set) var attribution: Attribution?

    init(fetch: @escaping DestinationWeather.Fetch) { self.fetch = fetch }

    func visibleHours(for request: TripWeatherRequest?) -> [String: DestinationHour] {
        guard let request, loaded == request else { return [:] }
        return hours
    }

    func refresh(_ request: TripWeatherRequest?, current: @MainActor () -> Bool,
                 sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
                 load: @MainActor () async throws -> Attribution) async {
        revision += 1
        let token = revision
        if loaded?.scope != request?.scope || loaded?.generation != request?.generation || request == nil {
            service = nil
        }
        loaded = nil
        hours = [:]
        func active() -> Bool { token == revision && !Task.isCancelled && current() }
        guard let request, active() else { return }
        if attribution == nil {
            guard let value = await Self.retryAttribution(active: active, load: load, sleep: sleep),
                  active() else { return }
            attribution = value
        }
        let cache = service ?? DestinationWeather(fetch: fetch)
        service = cache
        while active() {
            let result = await cache.load(request.stops)
            guard active() else { return }
            loaded = request
            hours = result
            let delay = await cache.refreshDelay()
            guard active() else { return }
            do { try await sleep(delay) } catch { return }
            guard active() else { return }
            hours = [:]
        }
    }

    static func retryAttribution<Value>(
        active: () -> Bool,
        load: @MainActor () async throws -> Value,
        sleep: @MainActor (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async -> Value? {
        var seconds = 5
        while !Task.isCancelled, active() {
            do {
                let value = try await load()
                return !Task.isCancelled && active() ? value : nil
            } catch is CancellationError {
                return nil
            } catch {
                guard !Task.isCancelled, active() else { return nil }
                do { try await sleep(.seconds(seconds)) } catch { return nil }
                seconds = min(seconds * 2, 300)
            }
        }
        return nil
    }
}
