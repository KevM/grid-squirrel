import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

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
        counter: Counter = Counter(),
        preference: PasskeyPreference? = nil
    ) -> PasskeyService {
        PasskeyService(
            api: api,
            authorizer: authorizer,
            preference: preference,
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

    @Test("Tesla loads independently of passkeys and retries a failed connection read")
    func teslaSettings() async {
        let api = PasskeyAPIFake()
        let model = AccountSettingsModel()
        await api.setDetailsUnavailable(true)
        await model.load(api, page: .tesla)
        #expect(model.showsSafariFallback(nativeAvailable: true))
        #expect(model.details == nil)
        await api.setDetailsUnavailable(false)
        await model.load(api, page: .tesla)
        #expect(model.details?.tesla == .connected)
        #expect(model.keys == nil)
        #expect(!model.loading && !model.showsSafariFallback(nativeAvailable: true))
        await api.setActionError(.rejected(statusCode: 423))
        #expect(await !model.perform(.disconnect, api: api, service: makeService(api: api)))
        #expect(model.message?.contains("Battery Saver") == true)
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

    @Test func automaticSignInNeedsSuccessAndStopsAfterCancellation() async throws {
        let suite = "PasskeyPreference-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let preference = PasskeyPreference(defaults: defaults, origin: "https://example.test")
        let api = PasskeyAPIFake()
        let service = makeService(api: api, preference: preference)
        await service.signInIfPreferred()
        #expect(await api.calls.isEmpty)
        try await service.register()
        #expect(preference.isPreferred)
        #expect(!PasskeyPreference(defaults: defaults, origin: "https://beta.example.test").isPreferred)
        await makeService(api: api, available: false, preference: preference).signInIfPreferred()
        #expect(preference.isPreferred)
        let authorizer = AuthorizerFake(assertError: PasskeyError.cancelled)
        let cancelled = makeService(api: api, authorizer: authorizer, preference: preference)
        await cancelled.signInIfPreferred()
        await cancelled.signInIfPreferred()
        #expect(cancelled.message == nil)
        #expect(await api.calls == ["registrationOptions", "register", "signInOptions"])
        #expect(!preference.isPreferred)
        await service.signInTapped()
        #expect(preference.isPreferred)
        await makeService(api: api, preference: preference).signInIfPreferred()
        #expect(await api.verifiedBodies.count == 2)
        #expect(preference.isPreferred)
    }
}
