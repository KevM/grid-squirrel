import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Rate plan editor submission")
struct RatePlanEditorSubmissionTests {
    @Test func reviewCannotFallThroughToCreate() async throws {
        let spy = try RatePlanReviewModelTests.Spy(preview: RatePlanResponseFixture.preview())
        let state = RatePlanEditorState(
            mode: .add, timeZone: .gmt, currency: "USD",
            onCreate: { _ in Issue.record("Unexpected direct write") },
            selection: spy.actions, scope: .reference
        )
        state.draft.name = "Residential"
        state.draft.effectiveFrom = Date(timeIntervalSince1970: 1_767_000_000)
        state.draft.end = .ongoing
        #expect(state.canReview)
        let saved = await state.save()
        #expect(!saved)
        #expect(!state.isSaving)
        state.startReview()
        #expect(state.review?.request.scope == .reference)
        #expect(state.review?.request == state.draft.selectionRequest(scope: .reference))
    }

    @Test(arguments: ["2025-12-31", "2026-01-01", "2026-01-02"])
    func reviewedReplacementMustCoverOriginalEnd(_ end: String) throws {
        let period = TariffPeriodDTO(
            periodId: 10, tariffId: 9, name: "Winter", version: 1, source: .manual,
            effectiveFrom: "2025-01-01", effectiveTo: "2026-01-01", isCurrentToday: false,
            updatedBy: nil, seasons: []
        )
        var draft = RatePlanDraft.makeBlank(timeZone: .gmt)
        draft.name = "Replacement"
        draft.effectiveFrom = RatePlanTimelineFormatting.parseYMD("2025-01-01", in: .gmt)
        draft.end = .endsOn(try #require(RatePlanTimelineFormatting.parseYMD(end, in: .gmt)))
        let reviewed = RatePlanEditorSubmission(mode: .edit(period), draft: draft, reviewScope: .actual)
        #expect((reviewed.problem == nil) == (end >= "2026-01-01"))
        let direct = RatePlanEditorSubmission(mode: .edit(period), draft: draft, reviewScope: nil)
        guard case .update(let id, let patch) = direct else {
            Issue.record("Expected a patch for a legacy server")
            return
        }
        #expect(id == 10)
        #expect(patch.effectiveTo == .set(end))
    }
}
