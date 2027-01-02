@testable import PWUsagePresentation
import Testing

@MainActor
struct BillingDaySavingTests {
    @Test("Invalid stored days start at one")
    func initialDay() {
        #expect(BillingDayPresentation.initialDay(0) == 1)
        #expect(BillingDayPresentation.initialDay(32) == 1)
        #expect(BillingDayPresentation.initialDay(14) == 14)
    }

    @Test("During a save a second submit is ignored and success follows only the chosen day")
    func saving() async {
        let state = BillingDaySaving()
        let saved = await state.run(day: 12) { day in
            #expect(day == 12)
            #expect(!state.canSave(15))
            let duplicate = await state.run(day: 15) { _ in Issue.record("Duplicate save") }
            #expect(!duplicate)
        }
        #expect(saved)
        #expect(!state.canSave(12))
        #expect(state.buttonTitle(for: 12, default: "Save") == "Saved")
        #expect(state.canSave(15))
        #expect(state.buttonTitle(for: 15, default: "Save") == "Save")
    }

    @Test("A failed change preserves the previous day and permits a retry")
    func retry() async {
        let state = BillingDaySaving()
        _ = await state.run(day: 12) { _ in }
        let saved = await state.run(day: 13) { _ in throw CancellationError() }
        #expect(!saved)
        #expect(state.failed)
        #expect(state.savedDay == 12)
        #expect(state.canSave(13))
        _ = await state.run(day: 13) { _ in }
        #expect(!state.failed)
        #expect(state.savedDay == 13)
    }
}
