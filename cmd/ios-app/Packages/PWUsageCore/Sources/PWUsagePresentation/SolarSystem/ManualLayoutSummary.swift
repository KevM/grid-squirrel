import Foundation
import PWUsageCore

/// Evaluate the total and comparison at the same instant, including on installation day.
struct ManualLayoutSummary {
    struct Face: Identifiable {
        let id: UUID
        let size: String
        let direction: String
    }

    struct Production {
        let size: String
        let planes: [(direction: String, tilt: String)]
    }

    let size: String
    let faces: [Face]
    let production: Production?
    let differences: [String]

    init(layout: ManualSolarLayout, detected: DetectedSolarLayout?, now: Date) {
        size = SolarSystemFormatting.kilowatts(layout.nameplateKw(on: now))
        faces = layout.systems.flatMap(\.faces).map { face in
            Face(id: face.id, size: SolarSystemFormatting.panelSize(face),
                 direction: face.azimuthDegrees.map(SolarSystemFormatting.direction) ?? "Direction found")
        }
        if let detected, detected.status == .detected {
            production = Production(
                size: SolarSystemFormatting.kilowatts(detected.planes.reduce(0) { $0 + $1.effectiveKw }),
                planes: detected.planes.map {
                    (SolarSystemFormatting.direction($0.azimuth), "\(Int($0.tilt.rounded()))° tilt")
                })
        } else {
            production = nil
        }
        differences = ManualLayoutComparison.flags(manual: layout, detected: detected, on: now)
            .map(SolarSystemFormatting.message)
    }
}
