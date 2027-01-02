import Observation
import PWUsageCore

/// Selection belongs to the settings screen. The site model retains offline
/// drafts across visits, while a presentation owns only its current editor.
@MainActor
@Observable
final class TrmnlEditorSession {
    private(set) var editor: TrmnlScreensEditorModel?
    private var selectionRevision = 0

    func current(in model: TrmnlSettingsModel) -> TrmnlScreensEditorModel? {
        guard let editor, model.owns(editor) else { return nil }
        return editor
    }

    /// Called by the view task keyed to the installation, including on reappearance.
    func open(in model: TrmnlSettingsModel) async {
        guard !Task.isCancelled else { return }
        selectionRevision += 1
        let opened = model.selectedEditor(retaining: editor)
        if editor !== opened { editor?.cancelPreview() }
        editor = opened
        guard let opened else { return }
        if opened.loadState == .ready {
            opened.previewSelectedScreen()
            _ = await opened.flush()
        } else {
            await opened.load()
        }
    }

    /// The destination can be removed, replaced or superseded during the flush.
    func select(_ id: Int, in model: TrmnlSettingsModel) async {
        selectionRevision += 1
        let revision = selectionRevision
        guard let destination = model.installation(id: id), destination != model.selection else { return }
        let source = model.selection
        if let current = current(in: model) {
            guard await current.flush(), !current.hasUnsavedChanges else { return }
        }
        guard !Task.isCancelled, revision == selectionRevision, model.selection == source,
              model.installation(id: id) == destination else { return }
        editor?.cancelPreview()
        model.selectedDeviceID = id
    }

    func leave() {
        selectionRevision += 1
        // A full-screen cover can hide Settings while still using the editor's preview.
        flush()
    }

    func flush() {
        guard let editor else { return }
        Task { _ = await editor.flush() }
    }
}
