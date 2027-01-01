import Combine
import Foundation
import PWUsageCore

/// Drives the email-and-code flow for both signing in and confirming an email. The views stay thin;
/// a verified code hands over to `onSignedIn`, which re-reads the server's gate
/// (after `beforeGateRefresh`, where a sign-in shows the passkey offer).
@MainActor
final class EmailCodeModel: ObservableObject {
    enum Purpose { case signIn, confirmEmail }

    enum Step: Equatable {
        case enterEmail
        case enterCode(challengeID: String)
        case done
    }

    @Published var email = ""
    @Published var code = ""
    @Published private(set) var step: Step = .enterEmail
    @Published private(set) var message: String?
    @Published private(set) var isWorking = false

    private let purpose: Purpose
    private let api: any AccountsAPI
    private let now: () -> Date
    private let onSignedIn: @MainActor () async -> Bool
    private let beforeGateRefresh: (@MainActor () async -> Void)?
    private var lastSubmittedCode: String?

    init(
        purpose: Purpose,
        api: any AccountsAPI,
        now: @escaping () -> Date = Date.init,
        onSignedIn: @escaping @MainActor () async -> Bool,
        beforeGateRefresh: (@MainActor () async -> Void)? = nil
    ) {
        self.purpose = purpose
        self.api = api
        self.now = now
        self.onSignedIn = onSignedIn
        self.beforeGateRefresh = beforeGateRefresh
    }

    /// Back to the email field, dropping the code and any challenge, so a wrong address can be fixed.
    func useDifferentEmail() {
        guard !isWorking else { return }
        step = .enterEmail
        code = ""
        message = nil
        lastSubmittedCode = nil
    }

    /// A complete code the server never ruled on (a dropped request, a 5xx) can be sent again.
    var canRetryCode: Bool {
        guard case .enterCode = step, !isWorking, message != nil else { return false }
        return lastSubmittedCode == nil && OneTimeCode.normalized(code) != nil
    }

    func retryCode() async {
        guard canRetryCode else { return }
        await codeChanged()
    }

    var canSendCode: Bool {
        !isWorking && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func sendCode() async {
        guard canSendCode else { return }
        isWorking = true
        defer { isWorking = false }
        message = nil
        let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let challengeID = try await startChallenge(email: trimmed)
            code = ""
            lastSubmittedCode = nil
            step = .enterCode(challengeID: challengeID)
        } catch {
            message = describe(error)
        }
    }

    /// Submits once the field holds six digits, and only once per distinct code. A code the server
    /// refused (wrong, expired, too many tries) is not resent; any other failure leaves it sendable.
    func codeChanged() async {
        guard case let .enterCode(challengeID) = step else { return }
        guard let digits = OneTimeCode.normalized(code) else {
            lastSubmittedCode = nil
            return
        }
        // A code typed during a verify is picked up when that verify finishes.
        guard !isWorking, digits != lastSubmittedCode else { return }
        lastSubmittedCode = digits
        isWorking = true
        message = nil
        do {
            let serverOffersPasskey = try await verify(challengeID: challengeID, code: digits)
            // The passkey offer comes before the gate moves the app on, only when the server says the
            // account has no passkey yet; email confirmation never offers.
            if serverOffersPasskey { await beforeGateRefresh?() }
            // The gate is read again with the new session; still seeing this screen's gate means the
            // sign-in did not take, so the owner starts over rather than facing a dead field.
            if await onSignedIn() {
                isWorking = false
                step = .enterEmail
                message = "Something went wrong. Try again."
            } else {
                step = .done
                isWorking = false
            }
        } catch {
            isWorking = false
            if !Self.isRefusedCode(error) { lastSubmittedCode = nil }
            message = describe(error)
            if OneTimeCode.normalized(code) != digits { await codeChanged() }
        }
    }

    private static func isRefusedCode(_ error: any Error) -> Bool {
        switch error as? AccountsAPIError {
        case .emailInUse, .wrongCode, .expired, .tooManyAttempts: true
        default: false
        }
    }

    private func startChallenge(email: String) async throws -> String {
        switch purpose {
        case .signIn: try await api.startEmailSignIn(email: email)
        case .confirmEmail: try await api.startEmailConfirmation(email: email)
        }
    }

    /// Returns whether the server suggests the passkey offer; only a sign-in can.
    private func verify(challengeID: String, code: String) async throws -> Bool {
        switch purpose {
        case .signIn:
            return try await api.verifyEmailSignIn(challengeID: challengeID, code: code)
        case .confirmEmail:
            try await api.verifyEmailConfirmation(challengeID: challengeID, code: code)
            return false
        }
    }

    private func describe(_ error: any Error) -> String {
        guard let error = error as? AccountsAPIError else { return "Something went wrong. Try again." }
        switch error {
        case .emailInUse:
            return "Use a different email, or sign out and sign in with this one to use the other account."
        case .invalidEmail: return "Enter a valid email address."
        case .wrongCode: return "That code didn't work. Check it and try again."
        case .expired: return "That code expired. Send a new one."
        case .tooManyAttempts: return "Too many tries. Send a new code."
        case let .retryLater(date):
            let minutes = max(1, Int((date.timeIntervalSince(now()) / 60).rounded(.up)))
            return minutes == 1 ? "Try again in a minute." : "Try again in \(minutes) minutes."
        case .unavailable: return "Email sign-in is unavailable right now. Try again soon."
        case .rejected: return "Something went wrong. Try again."
        }
    }
}
