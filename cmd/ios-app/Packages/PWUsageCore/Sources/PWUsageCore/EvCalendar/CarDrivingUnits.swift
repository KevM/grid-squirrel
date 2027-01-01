#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public enum EfficiencyUnit: String, CaseIterable, Codable, Equatable, Sendable {
    case miPerKwh = "mi_per_kwh"
    case whPerMi = "wh_per_mi"
    case kmPerKwh = "km_per_kwh"
    case kwhPer100km = "kwh_per_100km"

    var code: Int32 {
        switch self {
        case .miPerKwh: 0
        case .whPerMi: 1
        case .kmPerKwh: 2
        case .kwhPer100km: 3
        }
    }

    public var shortLabel: String {
        switch self {
        case .miPerKwh: "mi/kWh"
        case .whPerMi: "Wh/mi"
        case .kmPerKwh: "km/kWh"
        case .kwhPer100km: "kWh/100km"
        }
    }

    public var fractionDigits: Int {
        switch self {
        case .whPerMi: 0
        case .miPerKwh, .kmPerKwh, .kwhPer100km: 1
        }
    }
}

public struct EfficiencyPreset: Encodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let efficiencyMiPerKwh: Double

    public init(id: String, label: String, efficiencyMiPerKwh: Double) {
        self.id = id
        self.label = label
        self.efficiencyMiPerKwh = efficiencyMiPerKwh
    }
}

public enum CarDrivingUnits {
    public static let kmPerMile = JobRules.kmPerMile
    public static let minimumMiPerKwh = JobRules.minimum
    public static let maximumMiPerKwh = JobRules.maximum

    public static let crossoverMiPerKwh = 3.3

    public static let presets: [EfficiencyPreset] = [
        EfficiencyPreset(id: "sedan", label: "Sedan", efficiencyMiPerKwh: 3.8),
        EfficiencyPreset(id: "crossover", label: "Crossover", efficiencyMiPerKwh: crossoverMiPerKwh),
        EfficiencyPreset(id: "suv_truck", label: "SUV / Truck", efficiencyMiPerKwh: 2.3)
    ]

    public static func fromMiPerKwh(_ miPerKwh: Double, unit: EfficiencyUnit) -> Double {
        JobRules.display(miPerKwh, unit.code)
    }

    public static func toMiPerKwh(_ value: Double, unit: EfficiencyUnit) -> Double? {
        JobRules.canonical(value, unit.code)
    }

    public static func parseTags(from raw: String) -> [String]? {
        var tags: [String] = []
        let parts = raw.split { $0 == "," || $0.isWhitespace }
        for part in parts {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            let withoutHash = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
            let normalized = withoutHash.lowercased()
            guard !normalized.isEmpty, isNormalizedTag(normalized) else { return nil }
            if !tags.contains(normalized) { tags.append(normalized) }
        }
        guard tags.count <= 10 else { return nil }
        return tags
    }

    public static func isNormalizedTag(_ tag: String) -> Bool {
        !tag.isEmpty && tag.count <= 32 && tag.unicodeScalars.allSatisfy { scalar in
            (scalar >= "a" && scalar <= "z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == "_" || scalar == "-"
        }
    }
}
