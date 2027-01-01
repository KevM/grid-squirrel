import Foundation
import PWUsageCore

enum SolarSystemFormatting {
    static func kilowatts(_ value: Double) -> String {
        "\(value.formatted(.number.precision(.fractionLength(1)))) kW"
    }

    /// "SSW 202°".
    static func direction(_ azimuth: Double) -> String {
        let degrees = Int(azimuth.rounded()) % 360
        return "\(SolarSystemCompass.abbreviation(azimuth)) \(degrees)°"
    }

    static func panelSize(_ face: ManualSolarFace) -> String {
        "\(face.panelCount) × \(Int(face.panelWatts.rounded())) W"
    }

    static func faceSummary(_ face: ManualSolarFace, detected: [SolarLayoutPlane]) -> String {
        let fallback = detected.max { $0.dcKwp < $1.dcKwp }
        let azimuth = face.azimuthDegrees ?? fallback?.azimuth
        let tilt = face.tiltDegrees ?? fallback?.tilt
        return [panelSize(face), azimuth.map(direction), tilt.map { "\(Int($0.rounded()))° tilt" }]
            .compactMap(\.self).joined(separator: ", ")
    }

    static func message(for flag: ManualLayoutFlag) -> String {
        switch flag {
        case .azimuthOutsideDetectedRange(_, let entered, let found):
            "A face points \(Int(entered.rounded()))°, more than 5° from the \(Int(found.rounded()))° found."
        case .tiltOutsideDetectedRange(_, let entered, let found):
            "A face is tilted \(Int(entered.rounded()))°, more than 5° from the \(Int(found.rounded()))° found."
        case .directionCountDiffers(let entered, let found):
            "You entered \(count(entered, "direction")); \(found) \(found == 1 ? "was" : "were") found."
        case .capacityOutsideBand(let fitted, let nameplate):
            "Your production implies about \(kilowatts(fitted)) from panels rated "
                + "\(kilowatts(nameplate)). A healthy system usually makes 60–90%."
        }
    }

    private static func count(_ number: Int, _ noun: String) -> String {
        "\(number) \(noun)\(number == 1 ? "" : "s")"
    }
}

/// Compass names for a direction in degrees.
enum SolarSystemCompass {
    private static let abbreviations = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    private static let names = [
        "north", "north-northeast", "northeast", "east-northeast", "east", "east-southeast", "southeast",
        "south-southeast", "south", "south-southwest", "southwest", "west-southwest", "west", "west-northwest",
        "northwest", "north-northwest"]

    private static func index(_ azimuth: Double) -> Int {
        let normalized = (azimuth.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
        return Int((normalized / 22.5).rounded()) % 16
    }

    /// "SSW".
    static func abbreviation(_ azimuth: Double) -> String { abbreviations[index(azimuth)] }
    /// "south-southwest", for VoiceOver.
    static func name(_ azimuth: Double) -> String { names[index(azimuth)] }
}
