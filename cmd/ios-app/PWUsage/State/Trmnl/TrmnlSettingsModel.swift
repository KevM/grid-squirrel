import Foundation
import Observation
import PWUsageCore

/// The Trmnl screen's devices. One device at a time is edited (see `TrmnlScreensEditorModel`); a site with
/// none shows the default screen as a preview of what a device would get.
@MainActor
@Observable
final class TrmnlSettingsModel {
    enum Devices: Equatable {
        case loading
        case loaded([TrmnlDevice])
        case failed
    }

    private(set) var devices = Devices.loading
    /// The device being edited; nil until devices load, and when there are none.
    var selectedDeviceID: Int?
    private(set) var defaultPreview = TrmnlPreviewState.loading

    private let editors: TrmnlEditorRegistry
    private var deviceRevision = 0
    private var previewRevision = 0
    private let siteID: String
    private let api: any MobileTrmnlAPI

    init(siteID: String, api: any MobileTrmnlAPI) {
        self.siteID = siteID
        self.api = api
        editors = TrmnlEditorRegistry(siteID: siteID, api: api)
    }

    /// Reappearing Settings must keep drafts, but never across sites.
    static func forSite(
        _ id: String, api: any MobileTrmnlAPI, retaining current: TrmnlSettingsModel?
    ) -> TrmnlSettingsModel {
        if let current, current.siteID == id { return current }
        return TrmnlSettingsModel(siteID: id, api: api)
    }

    var selectedDevice: TrmnlDevice? {
        guard case .loaded(let devices) = devices else { return nil }
        return devices.first { $0.id == selectedDeviceID }
    }

    /// How many devices are connected, for the Settings row; nil until some are, so the row stays quiet
    /// while loading, on a failure and for a site with none.
    var connectedDeviceCount: Int? {
        guard case .loaded(let devices) = devices, !devices.isEmpty else { return nil }
        return devices.count
    }

    struct EditorKey: Equatable {
        let owner: ObjectIdentifier
        let installation: TrmnlInstallation?
    }

    var editorKey: EditorKey { EditorKey(owner: ObjectIdentifier(self), installation: selection) }

    var selection: TrmnlInstallation? { selectedDevice.map(TrmnlInstallation.init) }

    func installation(id: Int) -> TrmnlInstallation? {
        guard case .loaded(let devices) = devices else { return nil }
        return devices.first { $0.id == id }.map(TrmnlInstallation.init)
    }

    func owns(_ editor: TrmnlScreensEditorModel) -> Bool {
        selection == TrmnlInstallation(editor.device) && editors.owns(editor)
    }

    func selectedEditor(retaining current: TrmnlScreensEditorModel?) -> TrmnlScreensEditorModel? {
        guard let selectedDevice else { return nil }
        return editors.editor(for: selectedDevice, retaining: current)
    }

    func editor(for device: TrmnlDevice) -> TrmnlScreensEditorModel {
        editors.editor(for: device)
    }

    /// The settings detail needs a default preview for an empty device list.
    /// The parent only needs a count and never starts a preview.
    func load() async {
        guard case .loaded([])? = await refreshDevices() else { return }
        await loadDefaultPreview()
    }

    func reloadDevices() async {
        _ = await refreshDevices()
    }

    /// A current failure retains the last inventory. Only cancelled or superseded
    /// requests return nil, so they cannot trigger a preview.
    private func refreshDevices() async -> Devices? {
        deviceRevision += 1
        let revision = deviceRevision
        do {
            let loaded = try await api.fetchTrmnlDevices(siteID: siteID)
            guard !Task.isCancelled, revision == deviceRevision else { return nil }
            guard Set(loaded.map(\.id)).count == loaded.count else { throw PWUsageAPIError.invalidResponse }
            editors.retainOnly(loaded)
            if !loaded.isEmpty {
                previewRevision += 1
                defaultPreview = .loading
            }
            devices = .loaded(loaded)
            if !loaded.contains(where: { $0.id == selectedDeviceID }) { selectedDeviceID = loaded.first?.id }
        } catch {
            guard !Task.isCancelled, revision == deviceRevision else { return nil }
            if case .loading = devices { devices = .failed }
        }
        return devices
    }

    private func loadDefaultPreview() async {
        previewRevision += 1
        let revision = previewRevision
        do {
            let document = try await api.fetchTrmnlPreview(siteID: siteID, screen: nil)
            guard !Task.isCancelled, revision == previewRevision else { return }
            defaultPreview = .ready(document: document)
        } catch {
            guard !Task.isCancelled, revision == previewRevision else { return }
            defaultPreview = .unavailable
        }
    }
}
