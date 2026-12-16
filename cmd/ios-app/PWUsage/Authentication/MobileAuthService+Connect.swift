extension MobileAuthService {
    /// The same sheet flow as `signIn()`, carrying a single-use ticket so the server connects the
    /// Tesla account to the account the app is signed in to. The app never logs the ticket; it does appear in
    /// the `/login` request URL (platform request logs), where it is short-lived and single-use.
    func connectTesla(ticket: String) async throws {
        try await runWebLogin(connectTicket: ticket)
    }

    static func callbackError(_ error: String, reason: String?) -> AuthError {
        switch error {
        case "no_sites": .noSites
        case "connect_unavailable": .connectUnavailable
        case "account_sign_in_required": .accountSignInRequired
        case "connect_refused":
            reason.flatMap(ConnectRefusal.init(rawValue:)).map(AuthError.connectRefused) ?? .serverRejectedLogin
        default: .serverRejectedLogin
        }
    }
}
