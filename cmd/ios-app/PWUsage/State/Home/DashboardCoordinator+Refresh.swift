import Combine
import Foundation
import PWUsageCore

extension DashboardCoordinator: DashboardRefreshSession {
    func handle(_ error: Error, generation: Int, endpoint: Endpoint) {
        guard generation == siteGeneration else { return }
        if error as? PWUsageAPIError == .signInRequired {
            authenticationInvalidated()
            return
        }
        if error as? PWUsageAPIError == .requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED") {
            if endpoint == .power { livePowerNeedsConnection = true }
            requiresTeslaReconnect = true
            batteryHoldModel.connectionRequired()
        }
        switch endpoint {
        case .today:
            today.isUnavailable = true
        case .bill:
            bill.isUnavailable = true
        case .power:
            power.isUnavailable = true
        case .tariffs:
            tariffs.isUnavailable = true
        }
        markWaitFailed(endpoint)
    }

    func teslaConnectionRestored() {
        guard !livePowerNeedsConnection, !requiresTeslaCommandReauthorization else { return }
        if requiresTeslaReconnect { batteryHoldModel.connectionRestored() }
        requiresTeslaReconnect = false
    }

    func isAbandonedRequest() -> Bool {
        Task.isCancelled
    }
}
