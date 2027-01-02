import Foundation
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Rate setup submission")
struct PickerSubmissionTests {
    @Test func oneWriteAcrossSavingConfirmationAndDismissal() async {
        let submission = PickerSubmission<String>(confirmationHold: .milliseconds(600))
        var calls = 0
        submission.sleep = { duration in
            #expect(duration == .milliseconds(600))
            #expect(submission.choice == .saved("first"))
            #expect(submission.isSaving)
            #expect(!submission.isDone)
            await submission.submit(id: "during confirmation") {
                calls += 1
                return "unexpected"
            }
            throw CancellationError()
        }
        await submission.submit(id: "first") {
            calls += 1
            #expect(submission.choice == .saving("first"))
            #expect(submission.isSaving)
            await submission.submit(id: "during save") {
                calls += 1
                return "unexpected"
            }
            return "accepted"
        }
        submission.sleep = { _ in }
        await submission.submit(id: "after save") {
            calls += 1
            return "unexpected"
        }
        #expect(calls == 1)
        #expect(submission.outcome == "accepted")
        #expect(!submission.isSaving)
        #expect(submission.isDone)
    }

    @Test func cancellationDoesNotShowFailureOrFinish() async {
        let submission = PickerSubmission<Void>()
        await submission.submit(id: "a", failureMessage: "failed") { throw CancellationError() }
        #expect(!submission.isDone)
        #expect(!submission.isSaving)
        #expect(submission.choice == nil)
        #expect(submission.errorMessage == nil)
        await submission.submit(id: "b") {}
        #expect(submission.choice == .saved("b"))
    }

    @Test func skipDoesNotHoldOrHighlightARow() async {
        let submission = PickerSubmission<Void>(confirmationHold: .seconds(2))
        submission.sleep = { _ in Issue.record("Skip has no row to highlight") }
        await submission.submit(id: nil) {
            #expect(submission.choice == nil)
            #expect(submission.isSaving)
        }
        #expect(submission.choice == nil)
        #expect(submission.isDone)
    }

    @Test func failedSaveCanRetryWithAnotherChoice() async {
        let submission = PickerSubmission<Void>()
        await submission.submit(id: "a", failureMessage: "Retry") { throw URLError(.notConnectedToInternet) }
        #expect(submission.choice == nil)
        #expect(submission.errorMessage == "Retry")
        await submission.submit(id: "b") {
            #expect(submission.errorMessage == nil)
            #expect(submission.choice == .saving("b"))
        }
        #expect(submission.isDone)
    }
}
