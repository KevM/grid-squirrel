import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

/// Records the email calls and answers from settable results. Everything else is unused here.
actor AccountsAPIEmailFake: AccountsAPI {
    var startError: (any Error)?
    var verifyError: (any Error)?
    private(set) var calls: [String] = []
    private(set) var verifiedCodes: [String] = []
    private var challengeCount = 0

    func setStartError(_ error: (any Error)?) { startError = error }
    func setVerifyError(_ error: (any Error)?) { verifyError = error }
    private var verificationGate: AsyncStream<Void>?
    func pauseNextVerification(_ gate: AsyncStream<Void>) { verificationGate = gate }
    private var offerPasskey = true
    func setOfferPasskey(_ value: Bool) { offerPasskey = value }

    private func start(_ name: String, _ email: String) throws -> String {
        calls.append("\(name):\(email)")
        if let startError { throw startError }
        challengeCount += 1
        return "challenge-\(challengeCount)"
    }

    private func verify(_ name: String, _ challengeID: String, _ code: String) throws {
        calls.append("\(name):\(challengeID)")
        verifiedCodes.append(code)
        if let verifyError { throw verifyError }
    }

    func startEmailSignIn(email: String) throws -> String { try start("startSignIn", email) }
    func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool {
        var failure: (any Error)?
        do { try verify("verifySignIn", challengeID, code) } catch { failure = error }
        if let gate = verificationGate {
            verificationGate = nil
            for await _ in gate {}
        }
        if let failure { throw failure }
        return offerPasskey
    }
    func startEmailConfirmation(email: String) throws -> String { try start("startConfirm", email) }
    func verifyEmailConfirmation(challengeID: String, code: String) throws {
        try verify("verifyConfirm", challengeID, code)
    }

    func authStatus() async throws -> AuthStatus? { nil }
    func passkeySignInOptions() async throws -> Data { Data() }
    func verifyPasskeySignIn(_ response: Data) async throws {}
    func passkeyRegistrationOptions() async throws -> Data { Data() }
    func registerPasskey(_ response: Data) async throws {}
    func connectTicket() async throws -> String { "" }
}

@MainActor
struct EmailCodeModelTests {
    private final class Counter {
        var refreshes = 0
        var stillGated = false
    }

    private func makeModel(
        _ purpose: EmailCodeModel.Purpose = .signIn,
        api: AccountsAPIEmailFake,
        counter: Counter = Counter()
    ) -> EmailCodeModel {
        let model = EmailCodeModel(
            purpose: purpose,
            api: api,
            now: { Date(timeIntervalSince1970: 1000) },
            onSignedIn: {
                counter.refreshes += 1
                return counter.stillGated
            }
        )
        model.email = "owner@example.com"
        return model
    }

    private func enterCodeStep(_ model: EmailCodeModel) async {
        await model.sendCode()
    }

    @Test("The keyboard and send button both reject blank addresses")
    func blankEmail() async {
        let api = AccountsAPIEmailFake()
        let model = makeModel(api: api)
        model.email = "  \n"
        #expect(!model.canSendCode)
        await model.sendCode()
        #expect(await api.calls.isEmpty)
        #expect(model.step == .enterEmail)
    }

    @Test func testSendCodeMovesToEnterCode() async {
        let api = AccountsAPIEmailFake()
        let model = makeModel(api: api)
        await model.sendCode()
        #expect(model.step == .enterCode(challengeID: "challenge-1"))
        #expect(await api.calls == ["startSignIn:owner@example.com"])
    }

    @Test func testInvalidEmailShowsMessageAndStays() async {
        let api = AccountsAPIEmailFake()
        await api.setStartError(AccountsAPIError.invalidEmail)
        let model = makeModel(api: api)
        await model.sendCode()
        #expect(model.step == .enterEmail)
        #expect(model.message == "Enter a valid email address.")
    }

    @Test func testPastedCodeWithSpacesAutoSubmits() async {
        let api = AccountsAPIEmailFake()
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123 456"
        await model.codeChanged()
        #expect(await api.verifiedCodes == ["123456"])
        #expect(model.step == .done)
    }

    @Test func testFiveDigitsDoNotSubmit() async {
        let api = AccountsAPIEmailFake()
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "12345"
        await model.codeChanged()
        #expect(await api.verifiedCodes.isEmpty)
    }

    @Test func testSixDigitsAutoSubmitOnceOnly() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        await model.codeChanged()
        model.code = "1234567"
        await model.codeChanged()
        #expect(await api.verifiedCodes == ["123456"])
        model.code = "654321"
        await model.codeChanged()
        #expect(await api.verifiedCodes == ["123456", "654321"])
    }

    @Test func testWrongCodeKeepsTheCodeStepWithMessage() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "111111"
        await model.codeChanged()
        #expect(model.step == .enterCode(challengeID: "challenge-1"))
        #expect(model.message == "That code didn't work. Check it and try again.")
    }

    @Test func testExpiredCodeOffersANewCode() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.expired)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "111111"
        await model.codeChanged()
        #expect(model.message == "That code expired. Send a new one.")

        await api.setVerifyError(nil)
        await model.sendCode()
        #expect(model.step == .enterCode(challengeID: "challenge-2"))
        #expect(model.message == nil)
        #expect(model.code.isEmpty)
        model.code = "111111"
        await model.codeChanged()
        #expect(model.step == .done)
    }

    @Test func testOtherErrorsMapToMessages() async {
        let cases: [(AccountsAPIError, String)] = [
            (.tooManyAttempts, "Too many tries. Send a new code."),
            (.retryLater(Date(timeIntervalSince1970: 1030)), "Try again in a minute."),
            (.retryLater(Date(timeIntervalSince1970: 1000 + 150)), "Try again in 3 minutes."),
            (.unavailable, "Email sign-in is unavailable right now. Try again soon."),
            (.rejected(statusCode: 500), "Something went wrong. Try again.")
        ]
        for (error, text) in cases {
            let api = AccountsAPIEmailFake()
            await api.setStartError(error)
            let model = makeModel(api: api)
            await model.sendCode()
            #expect(model.message == text)
        }
    }

    @Test func testConfirmPurposeCallsTheAccountEndpoints() async {
        let api = AccountsAPIEmailFake()
        let model = makeModel(.confirmEmail, api: api)
        await model.sendCode()
        model.code = "123456"
        await model.codeChanged()
        #expect(await api.calls == ["startConfirm:owner@example.com", "verifyConfirm:challenge-1"])
    }

    @Test func testSuccessRefreshesTheGate() async {
        let api = AccountsAPIEmailFake()
        let counter = Counter()
        let model = makeModel(api: api, counter: counter)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        #expect(counter.refreshes == 1)
    }

    @Test func testTransientErrorAllowsTheSameCodeAgain() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.unavailable)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        await api.setVerifyError(nil)
        await model.codeChanged()
        #expect(await api.verifiedCodes == ["123456", "123456"])
        #expect(model.step == .done)
    }

    @Test func testEditingAfterWrongCodeAllowsRetypingIt() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        model.code = "12345"
        await model.codeChanged()
        model.code = "123456"
        await model.codeChanged()
        #expect(await api.verifiedCodes == ["123456", "123456"])
    }

    @Test func testGateUnchangedAfterVerifyOffersARetry() async {
        let api = AccountsAPIEmailFake()
        let counter = Counter()
        counter.stillGated = true
        let model = makeModel(api: api, counter: counter)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        #expect(model.step == .enterEmail)
        #expect(model.message == "Something went wrong. Try again.")
    }

    @Test func testCodeChangedDuringVerifyIsSubmittedAfterwards() async throws {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let (gate, release) = AsyncStream<Void>.makeStream()
        defer { release.finish() }
        await api.pauseNextVerification(gate)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "111111"
        let first = Task { await model.codeChanged() }
        try await eventually { model.isWorking }
        model.code = "222222"
        await model.codeChanged()
        release.finish()
        await first.value
        #expect(await api.verifiedCodes == ["111111", "222222"])
    }

    @Test func testUseADifferentEmailReturnsToTheEmailStep() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "111111"
        await model.codeChanged()
        #expect(model.message != nil)

        model.useDifferentEmail()

        #expect(model.step == .enterEmail)
        #expect(model.code.isEmpty)
        #expect(model.message == nil)
        await model.sendCode()
        #expect(model.step == .enterCode(challengeID: "challenge-2"))
    }

    @Test func testTryAgainResubmitsTheCodeAfterATransientError() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.unavailable)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        #expect(model.canRetryCode)

        await api.setVerifyError(nil)
        await model.retryCode()

        #expect(await api.verifiedCodes == ["123456", "123456"])
        #expect(model.step == .done)
    }

    @Test func emailConflictConsumesConfirmationCode() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.emailInUse)
        let model = makeModel(.confirmEmail, api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        #expect(!model.canRetryCode)
        #expect(model.message?.contains("different email") == true)
    }

    @Test func testTryAgainIsNotOfferedForARefusedCode() async {
        let api = AccountsAPIEmailFake()
        await api.setVerifyError(AccountsAPIError.wrongCode)
        let model = makeModel(api: api)
        await enterCodeStep(model)
        model.code = "123456"
        await model.codeChanged()
        #expect(!model.canRetryCode)
    }
}

@MainActor
struct EmailCodeModelOfferTests {
    private final class Order { var events: [String] = [] }

    private func run(_ purpose: EmailCodeModel.Purpose, serverOffers: Bool = true) async -> [String] {
        let order = Order()
        let api = AccountsAPIEmailFake()
        await api.setOfferPasskey(serverOffers)
        let model = EmailCodeModel(
            purpose: purpose,
            api: api,
            onSignedIn: {
                order.events.append("gate")
                return false
            },
            beforeGateRefresh: { order.events.append("offer") }
        )
        model.email = "owner@example.com"
        await model.sendCode()
        model.code = "123456"
        await model.codeChanged()
        return order.events
    }

    @Test func testSignInOffersBeforeTheGateMovesOn() async {
        #expect(await run(.signIn) == ["offer", "gate"])
    }

    @Test func testNoOfferWhenTheAccountAlreadyHasAPasskey() async {
        #expect(await run(.signIn, serverOffers: false) == ["gate"])
    }

    @Test func testConfirmingAnEmailNeverOffers() async {
        #expect(await run(.confirmEmail) == ["gate"])
    }
}
