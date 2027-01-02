import Observation

/// One bill start day save: whether it is running, what it saved, and whether it failed.
@MainActor
@Observable
final class BillingDaySaving {
    private(set) var isSaving = false
    private(set) var failed = false
    private(set) var savedDay: Int?

    func buttonTitle(for day: Int, default title: String) -> String {
        savedDay == day ? "Saved" : title
    }

    func canSave(_ day: Int) -> Bool {
        savedDay != day && !isSaving
    }

    /// Returns whether the day was saved. A second call while one is running does nothing.
    func run(day: Int, save: (Int) async throws -> Void) async -> Bool {
        guard !isSaving else { return false }
        isSaving = true
        failed = false
        defer { isSaving = false }
        do {
            try await save(day)
            savedDay = day
            return true
        } catch {
            failed = true
            return false
        }
    }
}
