import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

private actor PasskeyAPIFake: AccountsAPI, AccountSettingsAPI {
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

    private func makeService(
        api: PasskeyAPIFake,
        authorizer: AuthorizerFake = AuthorizerFake(),
        available: Bool = true,
        counter: Counter = Counter()
    ) -> PasskeyService {
        PasskeyService(
            api: api,
            authorizer: authorizer,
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

    @Test("Every eligible email sign-in can offer a passkey, even after saving or declining")
    func reofferAfterRemoval() async throws {
        let service = makeService(api: PasskeyAPIFake())
        for accept in [true, false, true] {
            let offered = Task { await service.offerIfNeeded() }
            try await eventually { service.isOffering }
            if accept { await service.acceptOffer() } else { service.declineOffer() }
            await offered.value
            #expect(!service.isOffering)
        }
    }

    @Test func testAcceptingTheOfferRegisters() async {
        let api = PasskeyAPIFake()
        let service = makeService(api: api)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        await service.acceptOffer()
        await offered.value
        #expect(await api.calls == ["registrationOptions", "register"])
        #expect(await api.registeredBodies == [Data("registration".utf8)])
        #expect(service.message == nil)
        #expect(!service.isOffering)
    }

    @Test("Confirmed sign-out supersedes a pending account read and other actions explain a refresh")
    func signOutDuringLoad() async throws {
        let (stream, release) = AsyncStream<Void>.makeStream()
        let api = PasskeyAPIFake(pause: stream)
        let service = makeService(api: api)
        let model = AccountSettingsModel()
        let read = Task { await model.load(api) }
        defer { release.finish() }
        try await eventually { model.details != nil }
        #expect(await !model.perform(.disconnect, api: api, service: service))
        #expect(model.message != nil)
        #expect(await model.perform(.signOut, api: api, service: service))
        #expect(await api.calls == ["signOutEverywhere"])
        release.finish()
        await read.value
        #expect(!model.loading && model.keys == nil)
    }

    @Test("Safari is a fallback while native controls are unavailable or a load needs retry")
    func safariFallback() async {
        let api = PasskeyAPIFake()
        let model = AccountSettingsModel()
        #expect(model.showsSafariFallback(nativeAvailable: false))
        #expect(!model.showsSafariFallback(nativeAvailable: true))
        await api.setDetailsUnavailable(true)
        await model.load(api)
        #expect(model.showsSafariFallback(nativeAvailable: true))
        await api.setDetailsUnavailable(false)
        await model.load(api)
        #expect(!model.showsSafariFallback(nativeAvailable: true))
    }

    @Test("Account can add a passkey outside the sign-in gate and retry a failed save")
    func manualRegistration() async {
        let api = PasskeyAPIFake()
        let service = makeService(api: api, available: false)
        let model = AccountSettingsModel()
        await model.load(api)
        #expect(model.keys == [])
        await api.setRegisterError(AccountsAPIError.rejected(statusCode: 409))
        _ = await model.perform(.add, api: api, service: service)
        #expect(model.keys == [])
        #expect(model.message?.contains("limit") == true)
        await api.setRegisterError(nil)
        _ = await model.perform(.add, api: api, service: service)
        #expect(model.keys?.count == 1)
        #expect(model.message == "Passkey saved.")
        #expect(!service.isOffering)
    }

    @Test("Cancelling the Account sheet leaves the count unchanged and shows no warning")
    func cancelledManualRegistration() async {
        let authorizer = AuthorizerFake(registerError: PasskeyError.cancelled)
        let api = PasskeyAPIFake()
        let service = makeService(api: api, authorizer: authorizer)
        let model = AccountSettingsModel()
        await model.load(api)
        _ = await model.perform(.add, api: api, service: service)
        #expect(model.keys == [])
        #expect(model.message == nil)
    }

    @Test("A second tap cannot start another sheet and a signed-out session cannot submit a late response")
    func interruptedManualRegistration() async throws {
        let api = PasskeyAPIFake()
        let authorizer = SuspendedAuthorizer()
        let service = PasskeyService(
            api: api, authorizer: authorizer, passkeysAvailable: { true }, refreshGate: { false }
        )
        let model = AccountSettingsModel()
        await model.load(api)
        let saving = Task { _ = await model.perform(.add, api: api, service: service) }
        try await eventually { authorizer.isSuspended }
        _ = await model.perform(.add, api: api, service: service)
        service.reset()
        authorizer.answer(.success(Data()))
        await saving.value
        #expect(await api.calls == ["registrationOptions"])
        #expect(model.keys == [])
        #expect(model.message == nil)
    }

    @Test("Account actions require confirmation from the server before changing local state")
    func accountActions() async throws {
        let api = PasskeyAPIFake()
        let service = makeService(api: api)
        let model = AccountSettingsModel()
        await model.load(api)
        #expect(await model.perform(.add, api: api, service: service))
        let key = try #require(model.keys?.first)
        await api.setActionError(.rejected(statusCode: 423))
        #expect(await !model.perform(.disconnect, api: api, service: service))
        #expect(model.message?.contains("Battery Saver") == true)
        #expect(model.details?.tesla == .connected)
        #expect(await !model.perform(.remove(key), api: api, service: service))
        #expect(model.keys == [key])
        #expect(await !model.perform(.signOut, api: api, service: service))
        await api.setActionError(nil)
        #expect(await model.perform(.remove(key), api: api, service: service))
        #expect(model.keys == [])
        #expect(await model.perform(.disconnect, api: api, service: service))
        #expect(await model.perform(.signOut, api: api, service: service))
    }

    @Test func testOfferSkippedWhenPasskeysUnavailable() async {
        let service = makeService(api: PasskeyAPIFake(), available: false)
        await service.offerIfNeeded()
        #expect(!service.isOffering)
    }

    @Test func testRegistrationFailureShowsTheMessageUntilContinue() async {
        let api = PasskeyAPIFake()
        await api.setRegisterError(AccountsAPIError.rejected(statusCode: 409))
        let service = makeService(api: api)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        await service.acceptOffer()
        #expect(service.isOffering)
        #expect(service.registrationFailed)
        #expect(service.message == "Could not save the passkey. You can add one later from your account.")
        service.declineOffer()
        await offered.value
        #expect(!service.isOffering)
        #expect(service.message == nil)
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

    @Test func testLeavingTheScreenEndsTheOffer() async {
        let service = makeService(api: PasskeyAPIFake())
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        service.abandonOffer()
        await offered.value
        #expect(!service.isOffering)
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
            api: PasskeyAPIFake(), authorizer: authorizer,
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
        let service = makeService(api: PasskeyAPIFake(), authorizer: AuthorizerFake(assertError: PasskeyError.failed))
        await service.signInTapped()
        #expect(service.message != nil)
        let offered = Task { await service.offerIfNeeded() }
        await settle()
        #expect(service.isOffering)

        service.reset()
        await offered.value

        #expect(!service.isOffering)
        #expect(service.message == nil)
    }
}
