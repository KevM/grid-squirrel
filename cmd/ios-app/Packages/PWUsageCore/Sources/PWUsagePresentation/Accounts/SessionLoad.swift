import PWUsageCore

enum SessionLoad {
    case launch(rejectedSiteID: String?)
    case reload
    case updateRetry

    enum Failure {
        case requireUpdate(AppUpdateRequirement)
        case keepUpdate
        case invalidate(message: String?, clearsUpdate: Bool)
        case launchOffline
        case reloadOffline(SessionScreen)
    }

    func failure(_ error: any Error, hasControl: Bool, keepsSession: @autoclosure () -> Bool) -> Failure {
        if case .updateRequired(let requirement) = error as? PWUsageAPIError {
            return .requireUpdate(requirement)
        }
        if error as? PWUsageAPIError == .signInRequired {
            let expired = "Your session expired. Sign in to continue."
            switch self {
            case .launch: return .invalidate(message: hasControl ? expired : nil, clearsUpdate: false)
            case .reload: return .invalidate(message: expired, clearsUpdate: false)
            case .updateRetry: return .invalidate(message: expired, clearsUpdate: true)
            }
        }
        switch self {
        case .updateRetry: return .keepUpdate
        case .launch: return .launchOffline
        case .reload: return .reloadOffline(keepsSession() ? .unavailable : .signedOut)
        }
    }
}
