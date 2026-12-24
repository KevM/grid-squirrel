/// Why the server refused to connect a Tesla account to the signed-in one. The raw values are the
/// `reason` the mobile callback carries.
enum ConnectRefusal: String, Equatable {
    case ownedByConfirmedAccount = "owned_by_confirmed_account"
    case signedInAccountNotEmpty = "signed_in_account_not_empty"
    case resolvedAccountInactive = "resolved_account_inactive"
    case noEnergyProducts = "no_energy_products"
    case archivePending = "archive_pending"
    case identityConflict = "identity_conflict"

    /// Mirrors the web's connect notice (`provider-connect.ts`, `account/page.tsx`); the `identityConflict` and
    /// `noEnergyProducts` strings come from `cmd/next-app/src/app/account/page.tsx`. The app is never
    /// told the other account's masked email, so the owned case uses the copy without an address.
    var message: String {
        switch self {
        case .ownedByConfirmedAccount:
            "This Tesla account is already connected to another \(Brand.name) account. "
                + "Sign in with that account's email, or have the owner invite you in the Tesla app."
        case .signedInAccountNotEmpty:
            "Your account is already connected to a different Tesla account."
        case .resolvedAccountInactive:
            "This Tesla account's \(Brand.name) account is closed. Contact support to reopen it."
        case .noEnergyProducts:
            "Tesla sign-in succeeded, but this account has no Powerwall or other Tesla Energy site yet. "
                + "We have not saved anything about this account."
        case .archivePending:
            "We’re deleting this home’s old energy history. Try connecting again later."
        case .identityConflict:
            "We couldn't connect this Tesla account. Contact support for help."
        }
    }
}
