import Observation
import PWUsageCore

/// One pushed editor owns its draft. The list model serializes writes across all editors.
@MainActor
@Observable
final class EvCalendarEditSession {
    var fields: EvCalendarFields?
    private(set) var errorMessage: String?
    private var isRemoved = false

    static func tags(_ matches: [String]?) -> String {
        guard let matches else { return "Sync to check" }
        return matches.isEmpty ? "No matches" : matches.map { "#\($0)" }.joined(separator: " ")
    }

    func saveDistanceAfterPause(_ id: String, in model: EvCalendarSettingsModel) async {
        guard let miles = fields?.maxRoundTripMiles else { return }
        let result = await model.saveDistanceAfterPause(id, miles: miles) {
            self.isRemoved ? nil : self.fields
        }
        if !Task.isCancelled { errorMessage = result }
    }

    func save(_ id: String, in model: EvCalendarSettingsModel) async {
        guard !isRemoved, let fields else { return }
        errorMessage = await model.update(id, to: fields)
    }

    func sync(_ id: String, in model: EvCalendarSettingsModel) async {
        guard !isRemoved else { return }
        errorMessage = nil
        await model.syncNow(saving: fields.map { (id, $0) })
    }

    func remove(_ id: String, in model: EvCalendarSettingsModel) async -> Bool {
        guard await model.delete(id) else {
            errorMessage = model.errorMessage
            return false
        }
        isRemoved = true
        return true
    }

    /// Snapshot before the navigation transition tears down the view.
    @discardableResult
    func finish(_ id: String, in model: EvCalendarSettingsModel) -> Task<String?, Never>? {
        guard !isRemoved else { return nil }
        let pending = fields
        return Task { await model.finishEditing(id, fields: pending) }
    }
}
