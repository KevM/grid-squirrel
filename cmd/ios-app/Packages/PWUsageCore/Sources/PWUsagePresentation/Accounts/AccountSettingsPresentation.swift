import Foundation

/// Account actions shared by the native and browser sign-in flows.
enum AccountSettingsPresentation {
    static func deletionURL(isDemo: Bool, apiOrigin: URL) -> URL? {
        isDemo ? nil : apiOrigin.appendingPathComponent("account-delete")
    }

    static let title = "Account"

    /// Only the newer sign-in flow supports email, passkeys and web account management.
    static func accountURL(accountsOn: Bool, isDemo: Bool, apiOrigin: URL) -> URL? {
        guard accountsOn, !isDemo else { return nil }
        return apiOrigin.appendingPathComponent("account")
    }
}

extension AccountDetails {
    var membershipDate: Date? {
        guard let memberSince, memberSince > 0 else { return nil }
        return Date(timeIntervalSince1970: memberSince / 1000)
    }
}

extension AccountDetails.Powerwall {
    var equipmentLabel: String {
        switch (count, model) {
        case let (count?, model?) where count > 1: "\(count) × \(model)"
        case let (_, model?): model
        case let (count?, nil): count == 1 ? "1 Powerwall" : "\(count) Powerwalls"
        default: "Powerwall"
        }
    }

    func installationLabel(locale: Locale = .current) -> String? {
        guard let day = installed ?? systemDate,
              let date = try? Date(day, strategy: .iso8601.year().month().day()) else { return nil }
        let style = Date.FormatStyle(date: .abbreviated, time: .omitted, locale: locale, timeZone: .gmt)
        let label = installed == nil ? "System installed" : "Installed"
        return "\(label) \(date.formatted(style))"
    }
}

extension AccountPasskey {
    var addedDate: String { createdAt.formatted(date: .abbreviated, time: .shortened) }
    var addedLabel: String { "Added \(addedDate)" }
    var lastUsedLabel: String {
        lastUsedAt.map { "Last used \($0.formatted(date: .abbreviated, time: .shortened))" } ?? "Never used"
    }
}

extension AccountDetails.TeslaStatus {
    var showsReconnect: Bool { self != .connected }

    var statusSymbol: String {
        switch self {
        case .connected: "checkmark.circle.fill"
        case .disconnected: "xmark.circle.fill"
        case .reconnect: "exclamationmark.triangle.fill"
        }
    }

    var label: String {
        switch self {
        case .connected: "Connected"
        case .disconnected: "Disconnected"
        case .reconnect: "Reconnect required"
        }
    }
}

extension AccountSettingsModel.Action {
    var title: String {
        switch self {
        case .add: "Add Passkey"
        case .remove: "Remove Passkey"
        case .disconnect: "Disconnect Tesla"
        case .signOut: "Sign Out Everywhere"
        }
    }

    var warning: String {
        switch self {
        case .add: ""
        case .remove(let key):
            "The passkey added \(key.addedDate) will stop working. "
                + "You can still sign in with email. Your password manager may keep a copy."
        case .disconnect:
            "Homes that rely on this connection will stop updating. You can still browse homes you keep access to."
        case .signOut:
            "This signs you out on every device, including this one, disconnects all connected apps "
                + "and revokes all integration tokens."
        }
    }
}
