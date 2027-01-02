import PWUsageCore

/// A database row alone cannot identify a destination for a pending write.
/// The save endpoint also uses the installation UUID and plugin setting.
struct TrmnlInstallation: Hashable {
    let id: Int
    let uuid: String
    let pluginSettingID: Int

    init(_ device: TrmnlDevice) {
        id = device.id
        uuid = device.uuid
        pluginSettingID = device.pluginSettingId
    }
}

/// A registry belongs to exactly one site. It never transfers an editor to a
/// new installation, even when the selected row ID stays the same.
@MainActor
final class TrmnlEditorRegistry {
    private let siteID: String
    private let api: any MobileTrmnlAPI
    private var editors: [TrmnlInstallation: TrmnlScreensEditorModel] = [:]

    init(siteID: String, api: any MobileTrmnlAPI) {
        self.siteID = siteID
        self.api = api
    }

    func owns(_ editor: TrmnlScreensEditorModel) -> Bool {
        editors[TrmnlInstallation(editor.device)] === editor
    }

    func editor(
        for device: TrmnlDevice, retaining current: TrmnlScreensEditorModel? = nil
    ) -> TrmnlScreensEditorModel {
        let key = TrmnlInstallation(device)
        if let kept = editors[key] {
            if kept.needsRetention || (kept === current && kept.loadState == .ready) { return kept }
            kept.invalidate()
        }
        let fresh = TrmnlScreensEditorModel(device: device, siteID: siteID, api: api)
        editors[key] = fresh
        return fresh
    }

    func retainOnly(_ devices: [TrmnlDevice]) {
        let active = Set(devices.map(TrmnlInstallation.init))
        for key in editors.keys where !active.contains(key) {
            editors.removeValue(forKey: key)?.invalidate()
        }
    }
}
