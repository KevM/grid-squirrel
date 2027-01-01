import Foundation

/// Invalid identity requires cleanup. Expiry alone keeps the home locked for revalidation.
public enum OfflineGrantDecision: Equatable, Sendable {
    case discard
    case lock
    case allow

    public static func evaluate(
        _ access: OfflineAccess, scope: String?, now: Date, locked: Bool
    ) -> Self {
        guard !access.scope.isEmpty, scope == access.scope, now >= access.verifiedAt else { return .discard }
        return locked || now >= access.expiresAt ? .lock : .allow
    }
}
