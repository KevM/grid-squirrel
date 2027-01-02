import Foundation

/// A one-shot UI hint scoped to this installation and server. Never identifies an account.
struct PasskeyPreference: PasskeyPreferenceStoring {
    let defaults: UserDefaults
    let origin: String
    private var key: String { "passkeyPreferred.\(origin)" }

    var isPreferred: Bool {
        get { defaults.bool(forKey: key) }
        nonmutating set { defaults.set(newValue, forKey: key) }
    }
}
