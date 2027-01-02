@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Shared rate plan review lifecycle")
struct RatePlanReviewSessionTests {
    typealias Session = RatePlanReviewSession<String, String, Int>

    private enum Failure: Error {
        case stale
        case offline
    }

    @Test func confirmationIsBoundToOnePreview() async {
        let session = Session(input: "plan")
        await session.load { input in
            #expect(input == "plan")
            return "first"
        }
        session.isAcknowledged = true
        session.isVerifiedAgainstBill = true
        #expect(session.canApply)
        await session.load { _ in "second" }
        #expect(session.preview == "second")
        #expect(!session.isAcknowledged)
        #expect(!session.isVerifiedAgainstBill)
        #expect(!session.canApply)
    }

    @Test func conflictRequiresAnotherDecisionBeforeWriting() async {
        let session = Session(input: "cleaned JSON", preview: "old")
        session.isAcknowledged = true
        session.isVerifiedAgainstBill = true
        var attempts = 0
        let applied = await session.apply(
            replacement: { _ in "new" },
            commit: { input, preview, verified in
                attempts += 1
                #expect(input == "cleaned JSON")
                #expect(preview == "old")
                #expect(verified)
                throw Failure.stale
            }
        )
        #expect(!applied)
        #expect(attempts == 1)
        #expect(session.isRefreshedAfterConflict)
        #expect(!session.canApply)
        #expect(session.applyError == nil)
        session.isAcknowledged = true
        let retried = await session.apply(
            replacement: { _ in nil },
            commit: { input, preview, verified in
                #expect(input == "cleaned JSON")
                #expect(preview == "new")
                #expect(!verified)
                return 10
            }
        )
        #expect(retried)
        #expect(session.phase == .applied(10))
    }

    @Test func retryAfterTransportFailureKeepsConfirmation() async {
        let session = Session(input: "request", preview: "review")
        session.isAcknowledged = true
        let applied = await session.apply(
            replacement: { _ in nil },
            commit: { _, _, _ in throw Failure.offline }
        )
        #expect(!applied)
        #expect(session.canApply)
        #expect(session.applyError != nil)
        #expect(!session.isRefreshedAfterConflict)
        let retried = await session.apply(replacement: { _ in nil }, commit: { _, _, _ in 42 })
        #expect(retried)
        #expect(session.applyError == nil)
    }

    @Test func applyingAndAppliedReviewsCannotWriteTwice() async {
        let session = Session(input: "request", preview: "review")
        session.isAcknowledged = true
        let applied = await session.apply(
            replacement: { _ in nil },
            commit: { _, _, _ in
                #expect(session.isApplying)
                #expect(!session.canApply)
                let duplicate = await session.apply(replacement: { _ in nil }, commit: { _, _, _ in 2 })
                #expect(!duplicate)
                return 1
            }
        )
        #expect(applied)
        await session.load { _ in "different preview" }
        #expect(session.phase == .applied(1))
        #expect(!session.canApply)
    }

    @Test func cancellationRestoresTheSameReviewWithoutAnError() async {
        let session = Session(input: "request", preview: "review")
        session.isAcknowledged = true
        let applied = await session.apply(
            replacement: { _ in nil },
            commit: { _, _, _ in throw CancellationError() }
        )
        #expect(!applied)
        #expect(session.preview == "review")
        #expect(session.applyError == nil)
        #expect(session.canApply)
    }
}
