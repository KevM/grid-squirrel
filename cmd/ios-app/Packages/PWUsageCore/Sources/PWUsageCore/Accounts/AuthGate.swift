import Foundation

/// Where the app should send the signed-out or incomplete owner, from `GET /api/auth/status`.
public enum AuthGate: Equatable, Sendable {
    case ready
    /// Accounts are off: the Tesla sign-in that existed before accounts.
    case teslaSignIn
    case signIn(passkeysAvailable: Bool)
    case confirmEmail
    case connectTesla
    case reconnectTesla

    public func endsSession(accountsSignIn: Bool) -> Bool {
        switch self {
        case .teslaSignIn: !accountsSignIn
        case .signIn: accountsSignIn
        default: false
        }
    }

    /// Maps a status response to the gate. `nil` means the status is not one the gate knows, and the
    /// caller keeps its current screen.
    public static func from(statusCode: Int, body: Data?, accountsSignIn: Bool) -> AuthGate? {
        let fields = AuthStatusBody(data: body)
        if accountsSignIn {
            return accountsGate(statusCode: statusCode, body: fields)
        }
        switch statusCode {
        case 204: return .ready
        case 401: return .teslaSignIn
        case 409: return .reconnectTesla
        default: return nil
        }
    }

    private static func accountsGate(statusCode: Int, body: AuthStatusBody) -> AuthGate? {
        switch statusCode {
        case 204:
            return .ready
        case 401:
            return .signIn(passkeysAvailable: body.passkeys ?? false)
        case 409:
            switch body.reason {
            case "email-unconfirmed": return .confirmEmail
            case "tesla-connect": return .connectTesla
            case "tesla-reconnect", nil: return .reconnectTesla
            default: return nil
            }
        default:
            return nil
        }
    }
}

/// A status response read as the gate plus whether the server's accounts switch is on.
public struct AuthStatus: Equatable, Sendable {
    public let gate: AuthGate
    public let accountsSignIn: Bool

    public init(gate: AuthGate, accountsSignIn: Bool) {
        self.gate = gate
        self.accountsSignIn = accountsSignIn
    }

    /// The server sends `X-Accounts-Sign-In: on` on every status response while the accounts switch is
    /// on. The body's `reason` is not a signal: the switch-off 401 carries one too.
    public static func from(statusCode: Int, body: Data?, accountsHeader: String?) -> AuthStatus? {
        let accountsSignIn = accountsHeader?.lowercased() == "on"
        guard let gate = AuthGate.from(statusCode: statusCode, body: body, accountsSignIn: accountsSignIn) else {
            return nil
        }
        return AuthStatus(gate: gate, accountsSignIn: accountsSignIn)
    }
}

/// The only fields of a status body the gate reads. Anything else in the body is ignored.
private struct AuthStatusBody {
    let reason: String?
    let passkeys: Bool?

    init(data: Data?) {
        let decoded = data.flatMap { try? JSONDecoder().decode(Wire.self, from: $0) }
        reason = decoded?.reason
        passkeys = decoded?.passkeys
    }

    private struct Wire: Decodable {
        let reason: String?
        let passkeys: Bool?
    }
}
