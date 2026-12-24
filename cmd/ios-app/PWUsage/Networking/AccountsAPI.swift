import Foundation
import PWUsageCore

/// Why an accounts request failed, mapped from the `error` string the server answers with.
enum AccountsAPIError: Error, Equatable {
    case invalidEmail
    case emailInUse
    case wrongCode
    /// The challenge expired, was already used, or never existed.
    case expired
    case tooManyAttempts
    case retryLater(Date)
    case unavailable
    case rejected(statusCode: Int)
}

/// The JSON endpoints the app signs in with. They set the `site_auth` cookie in the cookie jar
/// the app's session already shares, so a successful verify needs no token handling here.
protocol AccountsAPI: Sendable {
    /// `nil` when the status is not one the gate knows. A 401 is an answer here, never `signInRequired`.
    func authStatus() async throws -> AuthStatus?
    /// Returns the challenge id the code is verified against.
    func startEmailSignIn(email: String) async throws -> String
    /// Returns whether the server suggests the passkey offer (the account has no passkey yet).
    func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool
    func startEmailConfirmation(email: String) async throws -> String
    func verifyEmailConfirmation(challengeID: String, code: String) async throws
    /// The server's options JSON, decoded later with `WebAuthnJSON`.
    func passkeySignInOptions() async throws -> Data
    func verifyPasskeySignIn(_ response: Data) async throws
    /// Nil when this host does not support passkeys.
    func passkeyCount() async throws -> Int?
    func passkeyRegistrationOptions() async throws -> Data
    func registerPasskey(_ response: Data) async throws
    func connectTicket() async throws -> String
}
