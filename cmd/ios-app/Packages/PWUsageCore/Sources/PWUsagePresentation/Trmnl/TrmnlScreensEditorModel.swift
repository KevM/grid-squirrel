import Foundation
import Observation
import PWUsageCore

/// Edits the screens one Trmnl device rotates through. Changes save themselves: edits wait for a quiet
/// moment, then go up together, and adding, deleting or moving a screen saves at once. Each screen shows a
/// live preview of its own settings; previews wait for edits to go quiet too, since each one is a server
/// request, and are kept by settings so undoing a change costs nothing.
@MainActor
@Observable
final class TrmnlScreensEditorModel {
    enum Load: Equatable {
        case loading
        case ready
        case failed
    }

    /// Waits out a quiet period. Injected so tests control when a wait ends instead of racing a clock.
    typealias Sleep = @MainActor @Sendable (Duration) async throws -> Void
    static let realSleep: Sleep = { try await Task.sleep(for: $0) }

    let device: TrmnlDevice

    private(set) var loadState = Load.loading
    private var rotation: TrmnlScreenRotation?
    private let saves: TrmnlScreenSaves
    private var loadRevision = 0
    private var invalidated = false

    var saveState: TrmnlScreenSaves.Status { saves.status }
    var screens: [TrmnlManagedScreen] { rotation?.screens ?? [] }
    var selectedIndex: Int { rotation?.selectedIndex ?? 0 }
    var needsRetention: Bool { saves.needsRetention }

    private let previews: TrmnlScreenPreviews
    private let api: any MobileTrmnlAPI
    private let makeScreenID: () -> String

    init(
        device: TrmnlDevice, siteID: String, api: any MobileTrmnlAPI,
        previewDelay: Duration = .milliseconds(500), saveDelay: Duration = .milliseconds(1500),
        makeScreenID: @escaping () -> String = { "screen-\(Int(Date().timeIntervalSince1970 * 1000))" },
        sleep: @escaping Sleep = TrmnlScreensEditorModel.realSleep
    ) {
        self.device = device
        self.api = api
        previews = TrmnlScreenPreviews(delay: previewDelay, sleep: sleep, render: { config in
            try await api.fetchTrmnlPreview(siteID: siteID, screen: config)
        })
        saves = TrmnlScreenSaves(delay: saveDelay, sleep: sleep, write: { screens in
            try await api.saveTrmnlScreens(screens, for: device, siteID: siteID)
        })
        self.makeScreenID = makeScreenID
    }

    var hasUnsavedChanges: Bool { saves.hasChanges }
    var canAddScreen: Bool { rotation?.canAdd == true }
    var canDeleteScreen: Bool { rotation?.canDelete == true }

    func canMoveSelectedScreen(by offset: Int) -> Bool {
        rotation?.canMove(by: offset) == true
    }

    var selectedScreen: TrmnlManagedScreen? { rotation?.selected }
    var selectedScreenID: String? { selectedScreen?.id }

    var screenCaption: String {
        guard let rotation else { return "" }
        return TrmnlPresentation.screenCaption(
            index: rotation.selectedIndex, count: rotation.screens.count,
            isShowingNow: !hasUnsavedChanges && rotation.selectedIndex == device.screen.index)
    }

    func screenID(atOffset offset: Int) -> String? {
        let index = selectedIndex + offset
        guard screens.indices.contains(index) else { return nil }
        return screens[index].id
    }

    func selectScreen(id: String?) {
        guard let id, id != selectedScreenID, let index = screens.firstIndex(where: { $0.id == id }) else { return }
        select(index)
    }

    func preview(forScreenAt index: Int) -> TrmnlPreviewState {
        guard screens.indices.contains(index) else { return .loading }
        return preview(for: screens[index])
    }

    func preview(for screen: TrmnlManagedScreen) -> TrmnlPreviewState {
        previews.state(for: screen)
    }

    // MARK: Loading

    /// Opens on the screen the device is showing now.
    func load() async {
        guard !invalidated, !needsRetention else { return }
        loadRevision += 1
        let revision = loadRevision
        do {
            let loaded = try await api.fetchTrmnlScreens(uuid: device.uuid)
            guard !Task.isCancelled, revision == loadRevision else { return }
            guard let initial = TrmnlScreenRotation(loaded, current: device.screen.index) else {
                loadState = .failed
                return
            }
            previews.reset()
            rotation = initial
            saves.loaded(initial.screens)
            loadState = .ready
            previewSelectedScreen()
        } catch {
            guard !Task.isCancelled, revision == loadRevision else { return }
            loadState = .failed
        }
    }

    func select(_ index: Int) {
        guard rotation?.select(index) == true else { return }
        previewSelectedScreen()
    }

    func update(_ change: (inout TrmnlComponentConfig) -> Void) {
        guard rotation != nil else { return }
        rotation?.update(change)
        stage(immediately: false)
        previewSelectedScreen(afterEdit: true)
    }

    func addScreen() {
        guard canAddScreen, rotation?.add(id: makeScreenID()) == true else { return }
        stage(immediately: true)
        previewSelectedScreen()
    }

    func deleteSelectedScreen() {
        guard let id = selectedScreenID, rotation?.deleteSelected() == true else { return }
        previews.forget(id)
        stage(immediately: true)
        previewSelectedScreen()
    }

    func moveSelectedScreen(by offset: Int) {
        guard rotation?.moveSelected(by: offset) == true else { return }
        stage(immediately: true)
    }

    private func stage(immediately: Bool) {
        // A refresh launched before this edit no longer owns the draft.
        loadRevision += 1
        saves.stage(screens, immediately: immediately)
    }

    func flush() async -> Bool { await saves.flush() }
    func save() async -> Bool { await saves.save() }

    func previewSelectedScreen(afterEdit: Bool = false) {
        guard let screen = rotation?.selected else { return }
        previews.show(screen, afterEdit: afterEdit)
    }

    func invalidate() {
        invalidated = true
        loadRevision += 1
        saves.invalidate()
        previews.reset()
        rotation = nil
        loadState = .loading
    }

    func cancelPreview() {
        previews.cancel()
    }
}
