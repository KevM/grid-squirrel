import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trmnl draft persistence")
struct TrmnlScreenSavesTests {
    private let screen = TrmnlManagedScreen(id: "one", name: "Screen 1", componentConfig: .newScreen)
    private let device = TrmnlDevice.fixture(id: 1, uuid: "display")

    private func make(_ api: TrmnlScreensAPIStub) -> TrmnlScreensEditorModel {
        TrmnlScreensEditorModel(device: device, siteID: "home", api: api, saveDelay: .seconds(60))
    }

    @Test("Undo while saving keeps the editor until the original settings reach the server")
    func undoDuringWrite() async throws {
        let api = TrmnlScreensAPIStub(screens: [screen])
        let editor = make(api)
        await editor.load()
        api.pauseNextSave = true
        defer { api.resumeSave() }
        editor.update { $0.showLiveGrid.toggle() }
        let write = Task { await editor.flush() }
        try await eventually { api.isSavePaused }
        editor.update { $0.showLiveGrid.toggle() }
        #expect(!editor.hasUnsavedChanges)
        #expect(editor.needsRetention)
        api.resumeSave()
        #expect(await write.value)
        #expect(api.saves.map { $0.screens.first?.componentConfig.showLiveGrid } == [false, true])
        #expect(!editor.needsRetention)
    }

    @Test("Two flushes join the same write and agree on failure")
    func concurrentFlush() async throws {
        let api = TrmnlScreensAPIStub(screens: [screen])
        let editor = make(api)
        await editor.load()
        editor.update { $0.showLiveGrid.toggle() }
        api.pauseNextSave = true
        api.saveFailure = URLError(.timedOut)
        defer { api.resumeSave() }
        let first = Task { await editor.flush() }
        try await eventually { api.isSavePaused }
        let second = Task { await editor.flush() }
        api.resumeSave()
        #expect(await first.value == false)
        #expect(await second.value == false)
        #expect(editor.needsRetention)
        api.saveFailure = nil
        #expect(await editor.flush())
        #expect(api.saves.count == 1)
    }

    @Test("Malformed screen lists cannot enter the editor or trigger writes")
    func invalidLoad() async {
        for screens in [[], [screen, screen]] {
            let api = TrmnlScreensAPIStub(screens: screens)
            let editor = make(api)
            await editor.load()
            #expect(editor.loadState == .failed)
            editor.addScreen()
            editor.deleteSelectedScreen()
            editor.update { $0.showLiveGrid.toggle() }
            #expect(await editor.flush())
            #expect(api.saves.isEmpty)
            #expect(api.previewRequests.isEmpty)
        }
    }

    @Test("Reload cannot overwrite unsaved changes")
    func reloadWhileDirty() async {
        let api = TrmnlScreensAPIStub(screens: [screen])
        let editor = make(api)
        await editor.load()
        editor.update { $0.showLiveGrid.toggle() }
        await editor.load()
        #expect(editor.hasUnsavedChanges)
        #expect(await editor.flush())
        #expect(api.saves.first?.screens.first?.componentConfig.showLiveGrid == false)
    }
}
