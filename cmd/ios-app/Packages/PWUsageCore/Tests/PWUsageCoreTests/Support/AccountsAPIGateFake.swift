import Foundation
import PWUsageCore
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

/// Answers `authStatus()` from a queue; the last answer repeats. Everything else is unused here.
@MainActor
final class AccountsAPIGateFake: AccountsAPI {
    var statuses: [AuthStatus?]
    var statusError: (any Error)?
    private(set) var statusReads = 0
    var ticket = "tkt-1"
    var ticketError: (any Error)?
    private(set) var ticketRequests = 0

    init(_ statuses: [AuthStatus?]) { self.statuses = statuses }

    /// While set, each status read waits for `resumeStatus` instead of answering.
    var holdStatuses = false
    private var heldStatuses: [CheckedContinuation<AuthStatus?, Never>] = []
    var heldStatusCount: Int { heldStatuses.count }

    nonisolated func authStatus() async throws -> AuthStatus? {
        try await readStatus()
    }

    private func readStatus() async throws -> AuthStatus? {
        statusReads += 1
        if let statusError { throw statusError }
        if holdStatuses { return await withCheckedContinuation { heldStatuses.append($0) } }
        return statuses.count > 1 ? statuses.removeFirst() : statuses.first ?? nil
    }

    /// Answers the held read that started `index`-th.
    func resumeStatus(_ index: Int, with status: AuthStatus?) {
        heldStatuses[index].resume(returning: status)
    }

    nonisolated func startEmailSignIn(email: String) async throws -> String { "" }
    nonisolated func verifyEmailSignIn(challengeID: String, code: String) async throws -> Bool { false }
    nonisolated func startEmailConfirmation(email: String) async throws -> String { "" }
    nonisolated func verifyEmailConfirmation(challengeID: String, code: String) async throws {}
    nonisolated func passkeySignInOptions() async throws -> Data { Data() }
    nonisolated func verifyPasskeySignIn(_ response: Data) async throws {}
    nonisolated func passkeyRegistrationOptions() async throws -> Data { Data() }
    nonisolated func registerPasskey(_ response: Data) async throws {}
    nonisolated func connectTicket() async throws -> String {
        try await MainActor.run {
            ticketRequests += 1
            if let ticketError { throw ticketError }
            return ticket
        }
    }
}
