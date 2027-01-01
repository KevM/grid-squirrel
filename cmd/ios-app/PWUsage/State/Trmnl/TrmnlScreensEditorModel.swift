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

    var saveState: TrmnlScreenSaves.Status { saves.status }
    var screens: [TrmnlManagedScreen] { rotation?.screens ?? [] }
    var selectedIndex: Int { rotation?.selectedIndex ?? 0 }
    var needsRetention: Bool { saves.needsRetention }

    private var documents: [TrmnlComponentConfig: String] = [:]
    private var failed: Set<TrmnlComponentConfig> = []
    /// The last document each screen showed, kept while an edit's preview is on its way.
    private var shown: [String: String] = [:]
    private var pendingPreview: Task<Void, Never>?
    private let siteID: String
    private let api: any MobileTrmnlAPI
    private let previewDelay: Duration
    private let makeScreenID: () -> String
    private let sleep: Sleep

    init(
        device: TrmnlDevice, siteID: String, api: any MobileTrmnlAPI,
        previewDelay: Duration = .milliseconds(500), saveDelay: Duration = .milliseconds(1500),
        makeScreenID: @escaping () -> String = { "screen-\(Int(Date().timeIntervalSince1970 * 1000))" },
        sleep: @escaping Sleep = TrmnlScreensEditorModel.realSleep
    ) {
        self.device = device
        self.siteID = siteID
        self.api = api
        self.previewDelay = previewDelay
        saves = TrmnlScreenSaves(delay: saveDelay, sleep: sleep, write: { screens in
            try await api.saveTrmnlScreens(screens, for: device, siteID: siteID)
        })
        self.makeScreenID = makeScreenID
        self.sleep = sleep
    }

    var hasUnsavedChanges: Bool { saves.hasChanges }
    var canAddScreen: Bool { rotation?.canAdd == true }
    var canDeleteScreen: Bool { rotation?.canDelete == true }

    func canMoveSelectedScreen(by offset: Int) -> Bool {
        rotation?.canMove(by: offset) == true
    }

    /// The preview for the screen at `index`, as its settings are now. The last one it showed stays up
    /// while a newer one is on its way.
    func preview(forScreenAt index: Int) -> TrmnlPreviewState {
        guard screens.indices.contains(index) else { return .loading }
        let screen = screens[index]
        if let document = documents[screen.componentConfig] { return .ready(document: document) }
        if failed.contains(screen.componentConfig) { return .unavailable }
        return shown[screen.id].map { .ready(document: $0) } ?? .loading
    }

    // MARK: Loading

    /// Opens on the screen the device is showing now.
    func load() async {
        guard !needsRetention else { return }
        loadRevision += 1
        let revision = loadRevision
        do {
            let loaded = try await api.fetchTrmnlScreens(uuid: device.uuid)
            guard !Task.isCancelled, revision == loadRevision else { return }
            guard let initial = TrmnlScreenRotation(loaded, current: device.screen.index) else {
                loadState = .failed
                return
            }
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
        schedulePreview()
    }

    func addScreen() {
        guard canAddScreen, rotation?.add(id: makeScreenID()) == true else { return }
        stage(immediately: true)
        previewSelectedScreen()
    }

    func deleteSelectedScreen() {
        guard rotation?.deleteSelected() == true else { return }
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

    // MARK: Previews

    private func schedulePreview() {
        pendingPreview?.cancel()
        pendingPreview = Task { [previewDelay, sleep] in
            try? await sleep(previewDelay)
            guard !Task.isCancelled else { return }
            await loadSelectedPreview()
        }
    }

    private func previewSelectedScreen() {
        pendingPreview?.cancel()
        pendingPreview = Task { await loadSelectedPreview() }
    }

    private func loadSelectedPreview() async {
        guard screens.indices.contains(selectedIndex) else { return }
        let screen = screens[selectedIndex]
        let config = screen.componentConfig
        guard documents[config] == nil else { return }
        failed.remove(config)
        do {
            let document = try await api.fetchTrmnlPreview(siteID: siteID, screen: config)
            documents[config] = document
            shown[screen.id] = document
        } catch {
            guard !Task.isCancelled else { return }
            failed.insert(config)
        }
    }
}
