import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

private actor PasskeyAPIFake: AccountsAPI {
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

    func passkeyRegistrationOptions() async throws -> Data {
        calls.append("registrationOptions")
        return Data(#"{"challenge":"AQID","rp":{"id":"example.test"},"user":{"id":"BAUG","name":"owner"}}"#.utf8)
    }

    func registerPasskey(_ response: Data) async throws {
        calls.append("register")
        registeredBodies.append(response)
        if let registerError { throw registerError }
    }

    func authStatus() async throws -> AuthStatus? { nil }
    func startEmailSignIn(email: String) async throws -> String { "" }
    func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool { false }
    func startEmailConfirmation(email: String) async throws -> String { "" }
    func verifyEmailConfirmation(challengeID: String, code: String) async throws {}
    func connectTicket() async throws -> String { "" }
}

/// A registration sheet the test answers by hand.
@MainActor
private final class SuspendedAuthorizer: PasskeyAuthorizing {
    private var continuation: CheckedContinuation<Data, any Error>?
    var isSuspended: Bool { continuation != nil }

    func assert(_ options: WebAuthnJSON.AssertionOptions) async throws -> Data { Data() }

    func register(_ options: WebAuthnJSON.RegistrationOptions) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation = $0 }
    }

    func answer(_ result: Result<Data, any Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }
}

private struct AuthorizerFake: PasskeyAuthorizing {
    var assertError: (any Error)?
    var registerError: (any Error)?

    func assert(_ options: WebAuthnJSON.AssertionOptions) async throws -> Data {
        if let assertError { throw assertError }
        return Data("assertion".utf8)
    }

    func register(_ options: WebAuthnJSON.RegistrationOptions) async throws -> Data {
        if let registerError { throw registerError }
        return Data("registration".utf8)
    }
}

@MainActor
struct PasskeyServiceTests {
    private final class Counter {
        var refreshes = 0
        /// What the gate refresh reports: the sign-in did not take, the gate still asks to sign in.
        var stillSignedOut = false
    }

    private func makeDefaults() -> UserDefaults {
        let name = "PasskeyServiceTests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name) ?? .standard
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    private func makeService(
        api: PasskeyAPIFake,
        authorizer: AuthorizerFake = AuthorizerFake(),
        defaults: UserDefaults? = nil,
        available: Bool = true,
        counter: Counter = Counter()
    ) -> PasskeyService {
        PasskeyService(
            api: api,
            authorizer: authorizer,
            defaults: defaults ?? makeDefaults(),
            passkeysAvailable: { available },
            refreshGate: {
                counter.refreshes += 1
                return counter.stillSignedOut
            }
        )
    }

    private func settle() async {
        for _ in 0 ..< 20 { await Task.yield() }
    }

    @Test func testSignInSendsTheAssertionAndRefreshesTheGate() async throws {
        let api = PasskeyAPIFake()
        let counter = Counter()
        let service = makeService(api: api, counter: counter)
        try await service.signIn()
        #expect(await api.calls == ["signInOptions", "verifySignIn"])
        #expect(await api.verifiedBodies == [Data("assertion".utf8)])
        #expect(counter.refreshes == 1)
    }

    @Test func testCancelledSheetShowsNoMessage() async {
        let api = PasskeyAPIFake()
        let counter = Counter()
        let authorizer = AuthorizerFake(assertError: PasskeyError.cancelled)
        let service = makeService(api: api, authorizer: authorizer, counter: counter)
        await service.signInTapped()
        #expect(service.message == nil)
        #expect(await api.calls == ["signInOptions"])
        #expect(counter.refreshes == 0)
    }

    @Test func testFailedSignInShowsTheMessage() async {
        let service = makeService(api: PasskeyAPIFake(), authorizer: AuthorizerFake(assertError: PasskeyError.failed))
        await service.signInTapped()
        #expect(service.message == "Couldn't sign in with a passkey. Try again or continue with email.")
    }

    @Test func testOfferShowsOncePerDevice() async {
        let defaults = makeDefaults()
        let service = makeService(api: PasskeyAPIFake(), defaults: defaults)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        #expect(service.isOffering)
        service.declineOffer()
        await offered.value
        #expect(!service.isOffering)
        #expect(defaults.bool(forKey: "accounts.passkeyOfferSeen"))

        let again = makeService(api: PasskeyAPIFake(), defaults: defaults)
        await again.offerIfNeeded()
        #expect(!again.isOffering)
    }

    @Test func testAcceptingTheOfferRegistersAndMarksItSeen() async {
        let api = PasskeyAPIFake()
        let defaults = makeDefaults()
        let service = makeService(api: api, defaults: defaults)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        await service.acceptOffer()
        await offered.value
        #expect(await api.calls == ["registrationOptions", "register"])
        #expect(await api.registeredBodies == [Data("registration".utf8)])
        #expect(defaults.bool(forKey: "accounts.passkeyOfferSeen"))
        #expect(service.message == nil)
        #expect(!service.isOffering)
    }

    @Test func testOfferSkippedWhenPasskeysUnavailable() async {
        let defaults = makeDefaults()
        let service = makeService(api: PasskeyAPIFake(), defaults: defaults, available: false)
        await service.offerIfNeeded()
        #expect(!service.isOffering)
        #expect(!defaults.bool(forKey: "accounts.passkeyOfferSeen"))
    }

    @Test func testRegistrationFailureShowsTheMessageUntilContinue() async {
        let api = PasskeyAPIFake()
        await api.setRegisterError(AccountsAPIError.rejected(statusCode: 409))
        let defaults = makeDefaults()
        let service = makeService(api: api, defaults: defaults)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        await service.acceptOffer()
        #expect(service.isOffering)
        #expect(service.registrationFailed)
        #expect(service.message == "Could not save the passkey. You can add one later from your account.")
        #expect(!defaults.bool(forKey: "accounts.passkeyOfferSeen"))
        service.declineOffer()
        await offered.value
        #expect(!service.isOffering)
        #expect(service.message == nil)
        #expect(defaults.bool(forKey: "accounts.passkeyOfferSeen"))
    }

    @Test func testCancelledRegistrationReturnsToTheOfferSilently() async {
        let service = makeService(
            api: PasskeyAPIFake(),
            authorizer: AuthorizerFake(registerError: PasskeyError.cancelled)
        )
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        await service.acceptOffer()
        #expect(service.isOffering)
        #expect(service.message == nil)
        #expect(!service.registrationFailed)
        service.declineOffer()
        await offered.value
    }

    @Test func testNoStaleMessageAfterTheOfferOrBeforeTheNextSignIn() async {
        let service = makeService(api: PasskeyAPIFake(), authorizer: AuthorizerFake(assertError: PasskeyError.failed))
        await service.signInTapped()
        #expect(service.message != nil)
        let healthy = makeService(api: PasskeyAPIFake())
        await healthy.signInTapped()
        #expect(healthy.message == nil)
        // A message left from a failed attempt is cleared when the next sign-in starts.
        let api = PasskeyAPIFake()
        let flaky = makeService(api: api, authorizer: AuthorizerFake(assertError: PasskeyError.failed))
        await flaky.signInTapped()
        #expect(flaky.message != nil)
        await #expect(throws: PasskeyError.self) { try await flaky.signIn() }
        #expect(flaky.message == nil)
    }

    @Test func testLeavingTheScreenEndsTheOfferWithoutMarkingItSeen() async {
        let defaults = makeDefaults()
        let service = makeService(api: PasskeyAPIFake(), defaults: defaults)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        service.abandonOffer()
        await offered.value
        #expect(!service.isOffering)
        #expect(!defaults.bool(forKey: "accounts.passkeyOfferSeen"))
    }

    @Test func testSignInThatLeavesTheGateOnSignInShowsTheMessage() async {
        let counter = Counter()
        counter.stillSignedOut = true
        let service = makeService(api: PasskeyAPIFake(), counter: counter)
        await service.signInTapped()
        #expect(counter.refreshes == 1)
        #expect(service.message == "Something went wrong. Try again.")
        #expect(!service.isWorking)
    }

    @Test func testAbandonedOfferIgnoresALateRegistrationFailure() async throws {
        let authorizer = SuspendedAuthorizer()
        let service = PasskeyService(
            api: PasskeyAPIFake(), authorizer: authorizer, defaults: makeDefaults(),
            passkeysAvailable: { true }, refreshGate: { false }
        )
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        let accepting = Task { await service.acceptOffer() }
        try await eventually { authorizer.isSuspended }

        service.abandonOffer()
        authorizer.answer(.failure(PasskeyError.failed))
        await accepting.value
        await offered.value

        #expect(!service.registrationFailed)
        #expect(service.message == nil)
        #expect(!service.isOffering)
    }

    @Test func testResetEndsAnOpenOfferAndClearsTheMessage() async {
        let defaults = makeDefaults()
        let service = makeService(api: PasskeyAPIFake(), authorizer: AuthorizerFake(assertError: PasskeyError.failed),
                                  defaults: defaults)
        await service.signInTapped()
        #expect(service.message != nil)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        #expect(service.isOffering)

        service.reset()
        await offered.value

        #expect(!service.isOffering)
        #expect(service.message == nil)
        #expect(!defaults.bool(forKey: "accounts.passkeyOfferSeen"))
    }
}
