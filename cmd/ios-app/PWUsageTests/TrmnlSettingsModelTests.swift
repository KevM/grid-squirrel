import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Trmnl settings model")
struct TrmnlSettingsModelTests {
    private let first = TrmnlDevice.fixture(id: 1)
    private let second = TrmnlDevice.fixture(id: 2, uuid: "12345678-0000")

    @Test("The first device is selected once devices load")
    func selectsFirstDevice() async {
        let api = FakeTrmnlAPI(devices: .success([first, second]))
        let model = TrmnlSettingsModel(siteID: "site-1", api: api)
        #expect(model.devices == .loading)
        await model.load()
        #expect(model.devices == .loaded([first, second]))
        #expect(model.selectedDeviceID == 1)
        #expect(model.selectedDevice == first)
        #expect(api.previewRequests.isEmpty)
    }

    @Test("With no devices the site's default screen is previewed")
    func noDevicesPreviewsSite() async {
        let api = FakeTrmnlAPI(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        await model.load()
        #expect(model.selectedDeviceID == nil)
        #expect(model.defaultPreview == .ready(document: "<doc/>"))
        #expect(api.previewRequests == [.init(siteID: "s", screen: nil)])
    }

    @Test("Devices that fail to load say so, and a later failure keeps the list")
    func deviceFailure() async {
        let api = FakeTrmnlAPI(devices: .failure(URLError(.notConnectedToInternet)))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        await model.load()
        #expect(model.devices == .failed)

        api.devices = .success([first])
        await model.reloadDevices()
        #expect(model.devices == .loaded([first]))

        api.devices = .failure(URLError(.timedOut))
        await model.reloadDevices()
        #expect(model.devices == .loaded([first]))
    }

    @Test("A removed selection falls back to the first device")
    func reloadKeepsSelectionValid() async {
        let api = FakeTrmnlAPI(devices: .success([first, second]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        await model.load()
        model.selectedDeviceID = 2
        api.devices = .success([first])
        await model.reloadDevices()
        #expect(model.selectedDeviceID == 1)
    }

    @Test("The Settings row has a device count only once one is connected")
    func connectedDeviceCount() async {
        let api = FakeTrmnlAPI(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        #expect(model.connectedDeviceCount == nil)
        await model.reloadDevices()
        #expect(model.connectedDeviceCount == nil)
        api.devices = .success([first, second])
        await model.reloadDevices()
        #expect(model.connectedDeviceCount == 2)
        api.devices = .failure(URLError(.timedOut))
        await model.reloadDevices()
        #expect(model.connectedDeviceCount == 2)
        #expect(api.previewRequests.isEmpty)
    }

    @Test("Returning during a cancelled device load restarts only the interrupted editor")
    func interruptedSelection() async throws {
        let api = FakeTrmnlAPI(devices: .success([first, second]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        await model.reloadDevices()
        model.selectedDeviceID = second.id
        let interrupted = try #require(model.selectedEditor(retaining: nil))
        let task = Task { @MainActor in await interrupted.load() }
        task.cancel()
        await task.value
        #expect(interrupted.loadState == .loading)

        let resumed = try #require(model.selectedEditor(retaining: interrupted))
        #expect(resumed !== interrupted)
        #expect(resumed.device == second)
        await resumed.load()
        #expect(resumed.loadState == .ready)
        #expect(model.selectedEditor(retaining: resumed) === resumed)
        model.selectedDeviceID = first.id
        #expect(model.selectedEditor(retaining: resumed)?.device == first)
        model.selectedDeviceID = nil
        #expect(model.selectedEditor(retaining: resumed) == nil)
    }

    @Test("Returning to Settings keeps the selected device and failed save only for the same site")
    func returningToSettings() async {
        let api = FakeTrmnlAPI(devices: .success([first, second]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        await model.reloadDevices()
        model.selectedDeviceID = second.id
        let draft = model.editor(for: second)
        await draft.load()
        api.devices = .failure(URLError(.notConnectedToInternet))
        draft.update { $0.showEnergyChart = true }
        #expect(await draft.flush() == false)

        api.devices = .success([first, second])
        let reopened = TrmnlSettingsModel.forSite("s", api: api, retaining: model)
        await reopened.reloadDevices()
        #expect(reopened.selectedDevice == second)
        #expect(reopened.selectedEditor(retaining: draft) === draft)
        let retry = reopened.editor(for: second)
        #expect(retry === draft)
        #expect(retry.hasUnsavedChanges)
        #expect(await retry.flush())
        #expect(!retry.hasUnsavedChanges)
        #expect(TrmnlSettingsModel.forSite("other", api: api, retaining: reopened) !== reopened)
    }

    @Test("An editor is made for a device on the same site")
    func makesEditor() {
        let model = TrmnlSettingsModel(siteID: "s", api: FakeTrmnlAPI(devices: .success([])))
        #expect(model.editor(for: first).device == first)
    }

    @Test("Reopening a device gets a fresh editor, but one holding unsaved edits is kept")
    func keepsUnsavedDrafts() async {
        let api = FakeTrmnlAPI(devices: .success([]))
        let model = TrmnlSettingsModel(siteID: "s", api: api)
        let opened = model.editor(for: first)
        await opened.load()
        #expect(model.editor(for: first) !== opened)

        let draft = model.editor(for: first)
        await draft.load()
        draft.update { $0.showEnergyChart = true }
        #expect(draft.hasUnsavedChanges)
        #expect(model.editor(for: first) === draft)
        #expect(model.editor(for: second) !== draft)
    }
}

/// API calls run off the main actor and can overlap, so the recorded state sits behind a lock.
private final class FakeTrmnlAPI: MobileTrmnlAPI, @unchecked Sendable {
    struct PreviewRequest: Equatable {
        let siteID: String
        let screen: TrmnlComponentConfig?
    }

    private let lock = NSLock()
    private var storedDevices: Result<[TrmnlDevice], any Error>
    private var storedPreviewRequests: [PreviewRequest] = []

    init(devices: Result<[TrmnlDevice], any Error>) {
        storedDevices = devices
    }

    var devices: Result<[TrmnlDevice], any Error> {
        get { lock.withLock { storedDevices } }
        set { lock.withLock { storedDevices = newValue } }
    }

    var previewRequests: [PreviewRequest] { lock.withLock { storedPreviewRequests } }

    func fetchTrmnlDevices(siteID _: String) async throws -> [TrmnlDevice] {
        try devices.get()
    }

    func fetchTrmnlPreview(siteID: String, screen: TrmnlComponentConfig?) async throws -> String {
        lock.withLock { storedPreviewRequests.append(PreviewRequest(siteID: siteID, screen: screen)) }
        return "<doc/>"
    }

    func fetchTrmnlScreens(uuid _: String) async throws -> [TrmnlManagedScreen] {
        try Task.checkCancellation()
        return [TrmnlManagedScreen(id: "a", name: "Screen 1", componentConfig: .fixture())]
    }

    func saveTrmnlScreens(_: [TrmnlManagedScreen], for _: TrmnlDevice, siteID _: String) async throws {
        _ = try devices.get()
    }
}
