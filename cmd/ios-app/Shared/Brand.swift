import PWUsageCore

/// The user-facing product name. Every user-facing string takes it from here; the
/// `legacy_brand_name` SwiftLint rule rejects the old name in string literals.
/// Identifiers that keep the old name on purpose (URL scheme, bundle ids, headers,
/// asset names) are not user-facing and do not use this.
enum Brand {
    /// The URL scheme and cache folder keep the old name; see `LegacyIdentifiers`.
    static let legacyURLScheme = LegacyIdentifiers.urlScheme
    static let cacheFolderName = LegacyIdentifiers.cacheFolderName

    static let name = "Grid Squirrel"
    static let tagline = "Use power when it costs less."

    /// Copy for the rename transition. One place, so it can be deleted in one change.
    enum Transition {
        static let signInNote = "Tesla will ask you to allow “pwusage”. That’s us, Grid Squirrel’s earlier name."
        static let footer = "Grid Squirrel was called PWUsage. Same app, same account, and the same address for now."
    }
}
