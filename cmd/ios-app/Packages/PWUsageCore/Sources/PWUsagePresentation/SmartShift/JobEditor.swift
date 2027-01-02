import Foundation
import Observation
import PWUsageCore

/// Keeps the list and editor error destinations separate when a request outlives its sheet.
@Observable @MainActor
final class JobEditor {
    var draft: ProfileDraft?
    var validationMessage: String?
    /// True while an awaited create or duplicate is in flight, so a second tap can't submit it again.
    private(set) var isSaving = false
    /// Why the editor's last save failed; shown over the editor, which stays open with the draft.
    var editorError: String?
    /// Bumped each time the editor goes away, so a save that finishes later only closes the editor it
    /// came from, never one opened since.
    private var editorGeneration = 0

    func open(_ value: ProfileDraft) {
        editorError = nil
        draft = value
    }

    func editorDismissed() { editorGeneration += 1 }

    @discardableResult
    func save(_ draft: ProfileDraft, in store: LoadProfileStore) -> Task<Void, Never>? {
        guard draft.isValid else {
            editorError = draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? "Enter a name for this job."
                : "Energy and duration must be greater than zero. Check the car charge settings too."
            return nil
        }
        guard !isSaving else { return nil }
        isSaving = true
        let generation = editorGeneration
        return Task {
            defer { isSaving = false }
            do {
                let savedID: String
                if let id = draft.id {
                    try store.editProfile(id: id, edit: ProfileEdit(
                        name: draft.name, energyKwh: draft.energyKwh, durationHours: draft.durationHours,
                        carSettings: draft.carSettings, size: draft.size, actionVerb: draft.actionVerb,
                        symbol: draft.symbol, updatesSize: draft.kind == .custom))
                    savedID = id
                } else if draft.kind == .car, let settings = draft.carSettings {
                    savedID = try await store.createCarProfile(
                        name: draft.name, settings: settings, symbol: draft.symbol).id
                } else {
                    savedID = try await store.addProfile(draft.newProfile).id
                }
                try store.selectProfile(id: savedID)
                if generation == editorGeneration { self.draft = nil }
            } catch where generation == editorGeneration {
                editorError = message(for: error)
            } catch {
                // The editor this came from is gone; report on the Jobs list instead.
                validationMessage = message(for: error)
            }
        }
    }

    @discardableResult
    func duplicate(_ profile: LoadProfile, in store: LoadProfileStore) -> Task<Void, Never>? {
        guard !isSaving else { return nil }
        isSaving = true
        return Task {
            defer { isSaving = false }
            do {
                try await store.duplicateProfile(id: profile.id)
            } catch {
                validationMessage = message(for: error)
            }
        }
    }

    /// Surfaces the store's own reason for the failure, so a new `LoadProfileError`
    /// case explains itself; a failed request gets the server's reason or the connection line.
    func message(for error: Error) -> String {
        if let loadProfileError = error as? LoadProfileError,
           let description = loadProfileError.errorDescription {
            return description
        }
        return LoadProfileStore.message(for: error)
    }
}
