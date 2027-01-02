import Observation
import PWUsageCore

@MainActor
@Observable
final class ManualLayoutEditorModel {
    let detected: DetectedSolarLayout?
    let hasEntered: Bool
    var draft: ManualSolarLayout
    var isReviewing = false
    private(set) var isSaving = false
    private(set) var didFailToSave = false

    init(initial: ManualSolarLayout?, detected: DetectedSolarLayout?) {
        self.detected = detected
        hasEntered = initial != nil
        draft = initial ?? .starting(detected: detected)
    }

    var needsReview: Bool { detected?.status == .detected }

    func addSystem() {
        guard !isSaving, draft.canAddSystem else { return }
        var system = ManualSolarSystem(label: nil, installDate: nil, inverterAcKw: nil, faces: [])
        system.addFace(detected: nil)
        draft.systems.append(system)
    }

    func remove(_ system: ManualSolarSystem) {
        guard !isSaving, draft.systems.count > 1 else { return }
        draft.systems.removeAll { $0.id == system.id }
    }

    /// Clearing a stored override remains available even if the draft is invalid.
    func submit(removing: Bool = false, save: (ManualSolarLayout?) async -> Bool) async -> Bool {
        guard !isSaving, removing ? hasEntered : draft.canSave else { return false }
        isSaving = true
        defer { isSaving = false }
        didFailToSave = false
        if await save(removing ? nil : draft) { return true }
        didFailToSave = true
        isReviewing = false
        return false
    }
}
