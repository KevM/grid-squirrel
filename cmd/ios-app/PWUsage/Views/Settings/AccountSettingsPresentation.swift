import Foundation

/// The Settings "Account" row: it opens the web account page, so it needs accounts on and a real session.
enum AccountSettingsPresentation {
    static func deletionURL(isDemo: Bool, apiOrigin: URL) -> URL? {
        isDemo ? nil : apiOrigin.appendingPathComponent("account-delete")
    }

    static let title = "Account"

    /// The page the row opens; nil hides the row (accounts off, or the demo).
    static func accountURL(accountsOn: Bool, isDemo: Bool, apiOrigin: URL) -> URL? {
        guard accountsOn, !isDemo else { return nil }
        return apiOrigin.appendingPathComponent("account")
    }
}
