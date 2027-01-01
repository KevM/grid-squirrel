import Foundation
import Observation
import OSLog
import PWUsageCore

/// One home's charging forecast. The dashboard supplies session and location checks,
/// while this model owns the shared read, its cooldown and the displayed plan.
@MainActor
@Observable
final class EvForecastModel {
    enum Read { case forecast, saved, sync, withTrips }

    struct Session {
        let siteID: String
        let api: any EvCalendarAPI
        let isCurrent: @MainActor () -> Bool
        let validate: @MainActor (EvCalendarForecast) throws -> Void
        let apply: @MainActor (EvCalendarForecast) async -> Void
    }

    let tripCache: EvTripCache
    let reminders = EvChargeReminders()
    private let now: () -> Date
    private(set) var state: EvForecastState = .unsupported
    private(set) var refreshFailed = false
    var errorMessage: String?
    @ObservationIgnored var awaitsSession = false
    @ObservationIgnored private(set) var handledExpiry: Date?
    @ObservationIgnored private var expiryClaim = 0
    @ObservationIgnored private(set) var revision = 0
    @ObservationIgnored private(set) var task: Task<Bool, Never>?
    @ObservationIgnored private var syncing = false
    @ObservationIgnored private var lastLoadedAt: Date?
    @ObservationIgnored var store = EvPlanStore.shared

    init(now: @escaping () -> Date) {
        self.now = now
        tripCache = EvTripCache(now: now)
    }

    /// A saved plan can be shown but cannot trigger reminders or charge prompts.
    var live: EvCalendarForecast? {
        guard case let .loaded(forecast) = state else { return nil }
        return forecast
    }

    func reset(supported: Bool, saved: EvPlanSnapshot? = nil) {
        cancel()
        expiryClaim += 1
        handledExpiry = nil
        lastLoadedAt = nil
        awaitsSession = false
        refreshFailed = false
        errorMessage = nil
        tripCache.reset(saved: supported ? saved?.trips ?? [] : [])
        state = supported ? .waiting(saved: saved) : .unsupported
    }

    func cancel() {
        revision += 1
        task?.cancel()
        task = nil
    }

    func failWaitingPlan() {
        guard case let .waiting(saved) = state else { return }
        state = .failed(saved: saved)
        refreshFailed = true
    }

    func markIncomplete() {
        refreshFailed = true
    }

    func rejectStaleDistances() {
        tripCache.reset()
        lastLoadedAt = nil
        state = .failed(saved: nil)
        refreshFailed = true
        errorMessage = "Trip estimates need an update. Sync your calendars and try again."
    }

    func accept(_ forecast: EvCalendarForecast, scope: SolarForecastSiteScope?) {
        if !forecast.hasCalendars { tripCache.reset() }
        state = .loaded(forecast)
        save(forecast, scope: scope)
        let date = now()
        lastLoadedAt = date
        errorMessage = nil
        refreshFailed = forecast.syncStatus == "sync_failed"
        if let expired = state.latestExpiredPlan(now: date), let handledExpiry, expired <= handledExpiry {
            refreshFailed = true
        }
    }

    func save(_ forecast: EvCalendarForecast, scope: SolarForecastSiteScope?) {
        guard let scope, forecast.siteId == scope.siteID else { return }
        let snapshot = EvPlanSnapshot(forecast: forecast, trips: tripCache.trips, savedAt: now())
        do {
            try store.save(snapshot, for: scope)
        } catch {
            let kind = String(describing: type(of: error))
            Logger(subsystem: "fm.rodeo.pwusage", category: "ev-plan")
                .error("Could not save the charging plan: \(kind, privacy: .public)")
        }
    }

    /// Claim an expiry before suspension. A reset can start a new claim for the same timestamp.
    func refreshExpired(isCurrent: () -> Bool, refresh: () async -> Bool) async {
        guard let expired = state.latestExpiredPlan(now: now()),
              handledExpiry.map({ expired > $0 }) ?? true else { return }
        expiryClaim += 1
        let claim = expiryClaim
        handledExpiry = expired
        let answered = await refresh()
        guard claim == expiryClaim else { return }
        guard answered, isCurrent() else {
            handledExpiry = nil
            return
        }
        if state.latestExpiredPlan(now: now()) != nil { refreshFailed = true }
    }

    func refresh(
        _ mode: Read, bypassCooldown: Bool, session: Session, onCooldown: () async -> Void
    ) async -> Bool {
        guard session.isCurrent(), !Task.isCancelled else { return false }
        if !bypassCooldown {
            if syncing, let task { return await join(task) }
            if mode != .sync {
                if let lastLoadedAt, now().timeIntervalSince(lastLoadedAt) < 20 {
                    await onCooldown()
                    return false
                }
                if let task { return await join(task) }
            }
        }

        cancel()
        let token = revision
        let read = Task {
            defer { if token == revision { task = nil } }
            return await fetch(mode, session: session, token: token)
        }
        syncing = mode == .sync
        task = read
        return await join(read)
    }

    private func join(_ read: Task<Bool, Never>) async -> Bool {
        let answered = await read.value
        return !Task.isCancelled && answered
    }

    private func fetch(_ mode: Read, session: Session, token: Int) async -> Bool {
        func isCurrent() -> Bool {
            token == revision && !Task.isCancelled && session.isCurrent()
        }
        guard isCurrent() else { return false }
        do {
            let siteID = session.siteID
            let forecast = mode == .sync
                ? try await session.api.syncEvCalendar(siteID: siteID, force: true)
                : try await session.api.fetchEvCalendarForecast(siteID: siteID, syncIfStale: mode != .saved)
            guard isCurrent() else { return false }
            guard forecast.siteId == siteID else { throw PWUsageAPIError.invalidResponse }
            // After an uncertain edit, publish only when both reads have succeeded.
            var edited: [EvTripForecast]?
            if mode == .withTrips, forecast.hasCalendars, forecast.hasStaleTripEstimates != true {
                edited = try await session.api.fetchEvCalendarTrips(siteID: siteID).trips
                guard isCurrent() else { return false }
            }
            try session.validate(forecast)
            if let edited {
                tripCache.install(edited, for: forecast, preserveMapStops: true)
            } else if mode == .sync {
                tripCache.invalidate()
            }
            await session.apply(forecast)
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard isCurrent() else { return false }
            failWaitingPlan()
            refreshFailed = true
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load EV charging forecast."
            return true
        }
    }
}
