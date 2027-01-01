import Foundation
import PWUsageCore

/// Context needed to render and scrub the house model when inspecting a health finding.
struct SolarHouseInspectionContext: Equatable, Sendable {
    var layout: SolarLayout?
    var manualLayout: ManualSolarLayout?
    var result: SolarHealthInspection?
    var latitude = 40.0
    var longitude = 0.0
}

/// Short display category for a `SolarHealthFindingKind`, used in summary chips and the Findings sheet.
enum SolarHealthFindingCategory: Hashable, Sendable {
    case shading
    case soiling
    case aging
    case output

    init(kind: SolarHealthFindingKind) {
        switch kind {
        case .shading, .shadingGrowth: self = .shading
        case .soiling: self = .soiling
        case .aging: self = .aging
        case .stepFault, .lowOutput: self = .output
        }
    }

    var label: String {
        switch self {
        case .shading: "Shading"
        case .soiling: "Soiling"
        case .aging: "Aging"
        case .output: "Output"
        }
    }

    var systemImage: String {
        switch self {
        case .shading: "cloud.sun"
        case .soiling: "aqi.medium"
        case .aging: "clock.arrow.circlepath"
        case .output: "bolt.trianglebadge.exclamationmark"
        }
    }

    static func unique(in findings: [SolarHealthFinding]) -> [Self] {
        var seen: Set<Self> = []
        var ordered: [Self] = []
        for finding in findings {
            let category = Self(kind: finding.kind)
            if seen.insert(category).inserted {
                ordered.append(category)
            }
        }
        return ordered
    }
}
