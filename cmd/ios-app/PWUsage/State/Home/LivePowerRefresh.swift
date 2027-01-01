import Foundation
import PWUsageCore

/// Visibility belongs to the selected tab and survives a home switch.
/// A queued catch-up, like a running request, belongs to just one home.
@MainActor
final class LivePowerRefresh {
    private let api: any MobileDashboardDataAPI
    private let scheduler: DashboardRefreshScheduler
    private let cadenceNow: () -> ContinuousClock.Instant

    init(api: any MobileDashboardDataAPI, scheduler: DashboardRefreshScheduler,
         cadenceNow: @escaping () -> ContinuousClock.Instant) {
        self.api = api
        self.scheduler = scheduler
        self.cadenceNow = cadenceNow
    }

    private(set) var isVisible = true
    private var catchUp: Task<Void, Never>?

    func setVisible(_ visible: Bool, foreground: Bool, refresh: @escaping @MainActor () async -> Void) {
        guard visible != isVisible else { return }
        isVisible = visible
        catchUp?.cancel()
        catchUp = nil
        guard visible, foreground else { return }
        catchUp = Task {
            guard !Task.isCancelled else { return }
            await refresh()
        }
    }

    func refresh(
        siteID: String, force: Bool, awaitingReading: Bool, cadence: EndpointCadence,
        publish: @escaping @MainActor (Result<MobileLivePowerResponse, Error>) -> Void
    ) async {
        // Even a hidden screen must join an existing request before refreshing dependent summaries.
        if let running = scheduler[.power] {
            await running.value
            return
        }
        guard force || (isVisible && (awaitingReading || cadence.isDue(at: cadenceNow(), interval: .seconds(60))))
        else { return }
        let request = scheduler.start(.power) { [api] in
            do {
                let reading = try await api.fetchLivePower(siteID: siteID).validating(siteID: siteID)
                if !Task.isCancelled { publish(.success(reading)) }
            } catch {
                if !Task.isCancelled { publish(.failure(error)) }
            }
        }
        await request.value
    }
}
