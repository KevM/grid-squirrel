import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct RatePlanScreenTests {
    @Test func dismissalProtectsEditsAndAnInFlightSave() {
        let state = RatePlanEditorState(mode: .add, timeZone: .gmt, currency: "USD")
        #expect(state.screenTitle == "New Rate Plan")
        #expect(state.dismissal == .dismiss)
        state.draft.name = "Summer"
        #expect(state.dismissal == .confirmDiscard)
        state.isSaving = true
        #expect(state.dismissal == .blocked)
        state.isSaving = false
        state.draft.name = ""
        #expect(state.dismissal == .dismiss)
    }

    @Test func saveFailureTakesPrecedenceOverLocalValidation() {
        let state = RatePlanEditorState(mode: .add, timeZone: .gmt, currency: "USD")
        #expect(state.problem?.title == "Needs Attention")
        state.saveError = "Try again"
        #expect(state.problem?.title == "Couldn't Save")
        #expect(state.problem?.message == "Try again")
    }

    @Test(arguments: ["confirmed", "unconfirmed", "needs_reauth", "not_allowed", "unknown"])
    func teslaResultAndReconnectAreIndependent(_ outcome: String) {
        let sent = ["confirmed", "unconfirmed"].contains(outcome)
        #expect(TeslaSyncCopy.resultSymbol(outcome) == (sent ? "checkmark.circle.fill" : "exclamationmark.circle"))
        #expect(TeslaSyncCopy.offersReconnect(outcome) == ["needs_reauth", "not_allowed"].contains(outcome))
    }

    @Test func syncOfferRequiresAnAppliedChangeEvenIfTeslaIsAvailable() {
        let model = TariffTimelineModel()
        #expect(!model.showsSyncOffer(for: TeslaSyncModelTests.timeline(syncAvailable: true)))
    }
}
