import Foundation
import PWUsageCore

enum RatePlanEditorMode: Identifiable, Equatable {
    case add
    case copy(TariffPeriodDTO)
    case edit(TariffPeriodDTO)

    var id: String {
        switch self {
        case .add: "add"
        case .copy(let period): "copy-\(period.periodId)"
        case .edit(let period): "edit-\(period.periodId)"
        }
    }

    /// Names a plan saved in this mode must not reuse. An edited plan keeps its own name, which its
    /// other date ranges (separate tariff versions) share, as the server allows. Estimated plans
    /// never reserve a name: the server ignores them when checking names.
    func takenNames(among periods: [TariffPeriodDTO]) -> [String] {
        func normalized(_ name: String) -> String {
            name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        var ownName: String?
        if case .edit(let period) = self { ownName = normalized(period.name) }
        return periods.filter { $0.source != .estimated }.map(\.name).filter { normalized($0) != ownName }
    }

    func makeDraft(timeZone: TimeZone, takenNames: [String]) -> RatePlanDraft {
        var draft: RatePlanDraft = switch self {
        case .add: .makeBlank(timeZone: timeZone)
        case .copy(let period): RatePlanDraft(copyingFrom: period, timeZone: timeZone)
        case .edit(let period): RatePlanDraft(editing: period, timeZone: timeZone)
        }
        draft.takenNames = takenNames
        return draft
    }
}
