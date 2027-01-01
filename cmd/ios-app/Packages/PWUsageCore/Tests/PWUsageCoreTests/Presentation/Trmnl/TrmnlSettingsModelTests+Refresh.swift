import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension TrmnlSettingsModelTests {
    @Test("Detail loads a preview if refreshing an empty Settings inventory fails")
    func retainedEmptyInventory() async {
        let api = TrmnlSettingsAPIStub(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.reloadDevices()
        #expect(api.previewRequests.isEmpty)
        api.devices = .failure(URLError(.timedOut))
        await model.load()
        #expect(model.devices == .loaded([]))
        #expect(model.defaultPreview == .ready(document: "<doc/>"))
        #expect(api.previewRequests == [.init(siteID: "home", screen: nil)])
    }

    @Test("A cancelled or superseded failure cannot start a preview for a retained empty list",
          arguments: [true, false])
    func abandonedFailure(cancel: Bool) async throws {
        let api = TrmnlSettingsAPIStub(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.reloadDevices()
        api.devices = .failure(URLError(.timedOut))
        api.pauseNext(.devices)
        defer { api.resume(.devices) }
        let detail = Task { await model.load() }
        try await eventually { api.isWaiting(.devices) }
        if cancel {
            detail.cancel()
        } else {
            api.devices = .success([])
            await model.reloadDevices()
        }
        api.resume(.devices)
        await detail.value
        #expect(api.previewRequests.isEmpty)
    }

    @Test("Latest inventory wins over an older success or failure", arguments: [true, false])
    func overlappingRefresh(fails: Bool) async throws {
        let api = TrmnlSettingsAPIStub(devices: fails ? .failure(URLError(.timedOut)) : .success([]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        api.pauseNext(.devices)
        defer { api.resume(.devices) }
        let first = Task { await model.load() }
        try await eventually { api.isWaiting(.devices) }
        let device = TrmnlDevice.fixture(id: 3)
        api.devices = .success([device])
        await model.load()
        api.resume(.devices)
        await first.value
        #expect(model.selectedDevice == device)
        #expect(model.connectedDeviceCount == 1)
        #expect(api.previewRequests.isEmpty)
    }

    @Test("The empty-state preview is discarded if a device connects while it renders")
    func installedDuringPreview() async throws {
        let api = TrmnlSettingsAPIStub(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        api.pauseNext(.preview)
        defer { api.resume(.preview) }
        let preview = Task { await model.load() }
        try await eventually { api.isWaiting(.preview) }
        api.devices = .success([.fixture()])
        await model.reloadDevices()
        api.resume(.preview)
        await preview.value
        #expect(model.defaultPreview == .loading)
        #expect(model.connectedDeviceCount == 1)
    }

    @Test("Duplicate installation rows cannot evict a valid offline draft")
    func duplicateRows() async throws {
        let device = TrmnlDevice.fixture()
        let api = TrmnlSettingsAPIStub(devices: .success([device]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.load()
        let editor = try #require(model.selectedEditor(retaining: nil))
        await editor.load()
        editor.update { $0.showLiveGrid.toggle() }
        api.devices = .success([device, .fixture(id: device.id, uuid: "other")])
        await model.reloadDevices()
        #expect(model.connectedDeviceCount == 1)
        #expect(model.selectedEditor(retaining: editor) === editor)
        #expect(editor.hasUnsavedChanges)
        #expect(await editor.flush())
    }

    @Test("Site identity changes the editor task even when row IDs match")
    func siteChange() async {
        let api = TrmnlSettingsAPIStub(devices: .success([.fixture()]))
        let home = TrmnlSettingsModel(siteID: "home", api: api)
        let cabin = TrmnlSettingsModel(siteID: "cabin", api: api)
        await home.reloadDevices()
        await cabin.reloadDevices()
        #expect(home.selection == cabin.selection)
        #expect(home.editorKey != cabin.editorKey)
    }

    @Test("Ordinary device metadata updates preserve the active editor")
    func metadata() async throws {
        let api = TrmnlSettingsAPIStub(devices: .success([.fixture()]))
        let model = TrmnlSettingsModel(siteID: "home", api: api)
        await model.load()
        let key = model.editorKey
        let editor = try #require(model.selectedEditor(retaining: nil))
        await editor.load()
        api.devices = .success([.fixture(screenIndex: 1, screenCount: 2)])
        await model.reloadDevices()
        #expect(model.editorKey == key)
        #expect(model.selectedEditor(retaining: editor) === editor)
    }
}
