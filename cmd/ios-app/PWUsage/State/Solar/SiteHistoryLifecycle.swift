import Foundation
import Observation
import PWUsageCore

/// Follows the selected site in the foreground and keeps its full-history access current. The server
/// loads the history once the owner opts in; the phone only records the activity and shows the state.
@MainActor
@Observable
final class SiteHistoryLifecycle {
    /// The selected site's full-history access.
    let fullHistory: FullHistoryModel
    /// The selected site while the app is in the foreground.
    private(set) var lastScope: SolarForecastSiteScope?

    @ObservationIgnored private var activation = 0

    init(fullHistory: FullHistoryModel) {
        self.fullHistory = fullHistory
    }

    /// Follow the selected site and record its activity (the model skips a repeat within 15 minutes).
    @discardableResult
    func activate(scope: SolarForecastSiteScope) -> Task<Void, Never> {
        if lastScope != scope {
            activation += 1
            lastScope = scope
        }
        let ticket = activation
        return Task {
            guard activation == ticket, lastScope == scope else { return }
            await fullHistory.activate(scope: scope)
        }
    }

    /// Sign-out or a lost session: no work for anyone.
    func stop() {
        activation += 1
        fullHistory.end()
        lastScope = nil
    }

    static func live(api: any FullHistoryAPI) -> SiteHistoryLifecycle {
        SiteHistoryLifecycle(fullHistory: FullHistoryModel(api: api))
    }
}
