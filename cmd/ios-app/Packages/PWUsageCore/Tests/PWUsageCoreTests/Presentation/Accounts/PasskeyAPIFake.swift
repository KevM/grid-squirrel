import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

actor PasskeyAPIFake: AccountsAPI, AccountSettingsAPI {
    var calls: [String] = []
    var verifiedBodies: [Data] = []
    var registeredBodies: [Data] = []
    var registerError: (any Error)?
    func setRegisterError(_ error: (any Error)?) { registerError = error }

    func passkeySignInOptions() async throws -> Data {
        calls.append("signInOptions")
        return Data(#"{"challenge":"AQID","rpId":"example.test"}"#.utf8)
    }

    func verifyPasskeySignIn(_ response: Data) async throws {
        calls.append("verifySignIn")
        verifiedBodies.append(response)
    }

    private var keys: [AccountPasskey] = []
    private var actionError: AccountsAPIError?
    func setActionError(_ error: AccountsAPIError?) { actionError = error }
    private var detailsUnavailable = false
    func setDetailsUnavailable(_ unavailable: Bool) { detailsUnavailable = unavailable }

    func accountDetails() async throws -> AccountDetails {
        if detailsUnavailable { throw AccountsAPIError.unavailable }
        return AccountDetails(email: "member@example.test", verified: true, tesla: .connected)
    }

    private let pause: AsyncStream<Void>?
    init(pause: AsyncStream<Void>? = nil) { self.pause = pause }
    func passkeySummaries() async throws -> [AccountPasskey]? {
        if let pause { for await _ in pause { break } }
        return keys
    }
    func removePasskey(id: String) async throws {
        if let actionError { throw actionError }
        keys.removeAll { $0.id == id }
    }

    func disconnectTesla() async throws {
        if let actionError { throw actionError }
    }

    func signOutEverywhere() async throws {
        calls.append("signOutEverywhere")
        if let actionError { throw actionError }
    }

    func passkeyRegistrationOptions() async throws -> Data {
        calls.append("registrationOptions")
        return Data(#"{"challenge":"AQID","rp":{"id":"example.test"},"user":{"id":"BAUG","name":"owner"}}"#.utf8)
    }

    func registerPasskey(_ response: Data) async throws {
        calls.append("register")
        registeredBodies.append(response)
        if let registerError { throw registerError }
        keys.append(.init(id: UUID().uuidString, createdAt: Date(), lastUsedAt: nil))
    }

    func authStatus() async throws -> AuthStatus? { nil }
    func startEmailSignIn(email: String) async throws -> String { "" }
    func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool { false }
    func startEmailConfirmation(email: String) async throws -> String { "" }
    func verifyEmailConfirmation(challengeID: String, code: String) async throws {}
    func connectTicket() async throws -> String { "" }
}
