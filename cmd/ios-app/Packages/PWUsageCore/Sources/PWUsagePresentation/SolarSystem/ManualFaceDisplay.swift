import PWUsageCore

struct ManualFaceDisplay {
    let face: ManualSolarFace
    let number: Int
    let detected: DetectedSolarLayout?

    var title: String { face.label ?? "Face \(number)" }

    var summary: String {
        face.isValid ? SolarSystemFormatting.panelSize(face) : "Needs a fix"
    }

    func error(for field: ManualSolarFace.Field) -> String? {
        guard face.invalidFields.contains(field) else { return nil }
        return Self.message(for: field)
    }

    /// What an invalid value of each field should say.
    private static func message(for field: ManualSolarFace.Field) -> String {
        switch field {
        case .panelCount: "Enter 1 to 1,000 panels."
        case .panelWatts: "Panel watts are between 50 and 1,000."
        case .azimuth: "Direction is 0 to 360°. South is 180°."
        case .tilt: "Tilt is 0 to 90°. Flat is 0°."
        }
    }

    func hint(_ value: KeyPath<DetectedSolarLayout.Plane, Double>) -> String {
        guard let plane = detected?.planes.max(by: { $0.dcKwp < $1.dcKwp }) else { return "Optional" }
        return "Found: \(Int(plane[keyPath: value].rounded()))"
    }
}
