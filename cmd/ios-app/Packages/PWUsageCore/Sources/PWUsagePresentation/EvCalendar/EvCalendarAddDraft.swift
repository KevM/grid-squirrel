import Observation
import PWUsageCore

/// A link change invalidates the previous check and any error from the last submission.
@MainActor
@Observable
final class EvCalendarAddDraft {
    let checker: CalendarLinkChecker
    var fields = EvCalendarFields()
    private(set) var errorMessage: String?
    var link = "" {
        didSet {
            guard oldValue != link else { return }
            errorMessage = nil
            checker.linkChanged(link)
        }
    }

    init(checker: CalendarLinkChecker) {
        self.checker = checker
    }

    func canAdd(to model: EvCalendarSettingsModel) -> Bool {
        checker.canAdd(link, isSaving: model.addProgress != nil)
    }

    func submit(to model: EvCalendarSettingsModel) async -> Bool {
        guard canAdd(to: model) else { return false }
        let submitted = link
        let message = await model.add(url: submitted, fields: fields)
        guard submitted == link else { return false }
        errorMessage = message
        return message == nil
    }
}
