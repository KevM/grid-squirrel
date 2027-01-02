import PWUsageCore

enum SessionScreen: Equatable {
    case bootstrapping
    case signedOut
    case signedIn
    case noSites
    case unavailable
    /// Accounts are on and the server wants something before the dashboard.
    case accountGate(AuthGate)

    /// A verified signed-in session is already loaded; only the transient states retry.
    func canBootstrap(verified: Bool) -> Bool {
        switch self {
        case .signedIn: !verified
        case .signedOut, .unavailable, .accountGate: false
        case .bootstrapping, .noSites: true
        }
    }

    func home(among sites: [MobileSite], selectedID: String?) -> MobileSite? {
        guard self == .signedIn else { return nil }
        return sites.first { $0.id == selectedID }
    }
}
