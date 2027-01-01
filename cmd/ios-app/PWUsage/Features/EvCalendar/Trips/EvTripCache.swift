import Foundation
import Observation
import PWUsageCore

/// The selected home's trip list. Saved trips are displayable immediately, but only a live
/// answer can confirm that a forecast has no trips or supply keys for its map.
@MainActor
@Observable
final class EvTripCache {
    private struct Key: Equatable {
        let siteID: String
        let generatedAt: String

        init(_ forecast: EvCalendarForecast) {
            siteID = forecast.siteId
            generatedAt = forecast.generatedAt
        }
    }

    private enum Request {
        case idle
        case loading(Key, Task<Void, Never>)
        case complete(Key)
    }

    let mapStops: EvMapStopsModel
    private(set) var trips: [EvSavedTrip] = []
    private var verifiedFor: Key?
    @ObservationIgnored private var request = Request.idle

    init(now: @escaping () -> Date) {
        mapStops = EvMapStopsModel(now: now)
    }

    func knowsTrips(for forecast: EvCalendarForecast?) -> Bool {
        guard let forecast, forecast.hasCalendars else { return false }
        return verifiedFor == Key(forecast)
    }

    func reset(saved: [EvSavedTrip] = []) {
        invalidate()
        trips = saved
        mapStops.reset()
    }

    /// A sync may reuse the timestamp. Keep the list visible until the new read lands.
    func invalidate() {
        cancelRequest()
        verifiedFor = nil
    }

    /// A failed session check suspends network access but keeps offline readings available.
    func suspend() {
        cancelRequest()
        mapStops.cancelRequest()
    }

    /// An uncertain edit needs a full reread. Keep the last verified plan while it runs.
    func cancelRequest() {
        if case let .loading(_, task) = request { task.cancel() }
        request = .idle
    }

    func install(_ edited: [EvTripForecast], for forecast: EvCalendarForecast, preserveMapStops: Bool) {
        cancelRequest()
        if !preserveMapStops { mapStops.reset() }
        publish(edited, for: Key(forecast))
    }

    /// Callers share a cache-owned task. A forced refresh supersedes it, even when
    /// the transport ignores cancellation and eventually returns a successful answer.
    func refresh(
        force: Bool,
        api: any EvCalendarAPI,
        currentForecast: @escaping @MainActor () -> EvCalendarForecast?,
        save: @escaping @MainActor (EvCalendarForecast) -> Void
    ) async {
        guard let forecast = currentForecast(), forecast.hasCalendars else { return }
        let key = Key(forecast)
        if !force {
            switch request {
            case let .loading(active, task) where active == key:
                await task.value
                return
            case let .complete(loaded) where loaded == key: return
            default: break
            }
        }
        cancelRequest()
        let task = Task {
            guard !Task.isCancelled else { return }
            do {
                let response = try await api.fetchEvCalendarTrips(siteID: key.siteID)
                guard !Task.isCancelled else { return }
                guard let current = currentForecast(), current.hasCalendars, Key(current) == key else {
                    request = .idle
                    return
                }
                publish(response.trips, for: key)
                save(current)
            } catch {
                if !Task.isCancelled { request = .idle }
            }
        }
        request = .loading(key, task)
        await task.value
    }

    private func publish(_ result: [EvTripForecast], for key: Key) {
        trips = result.map(EvSavedTrip.init)
        verifiedFor = key
        request = .complete(key)
    }
}
