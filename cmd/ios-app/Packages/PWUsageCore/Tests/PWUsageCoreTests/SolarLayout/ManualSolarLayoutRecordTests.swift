import Foundation
@testable import PWUsageCore
import Testing

@Suite("Manual Solar Layout record")
struct ManualSolarLayoutRecordTests {
    private let locA = SolarHomeLocation(latitude: 37.77, longitude: -122.41, source: .device)

    // MARK: - Record

    @Test("A record stored before manual layouts decodes with no manual layout")
    func legacyRecordDecodes() throws {
        let legacy = """
        {"location":{"latitude":37.77,"longitude":-122.41,"source":"device"},"locationSetAt":100}
        """
        let record = try JSONDecoder().decode(SolarLayoutRecord.self, from: Data(legacy.utf8))
        #expect(record.location == locA)
        #expect(record.manualLayout == nil)
        #expect(record.manualSetAt == nil)
    }

    @Test("A manual layout survives a JSON round trip")
    func jsonRoundTrip() throws {
        let record = SolarLayoutRecord(
            location: locA, locationSetAt: Date(timeIntervalSince1970: 1),
            manualLayout: Self.layout(), manualSetAt: Date(timeIntervalSince1970: 5))
        let decoded = try JSONDecoder().decode(SolarLayoutRecord.self, from: JSONEncoder().encode(record))
        #expect(decoded == record)
    }

    @Test("Forecast fallback retains zero angles and never clips at a partial inverter sum")
    func forecastFallback() throws {
        let face = ManualSolarFace(panelCount: 10, panelWatts: 400, azimuthDegrees: 0)
        let other = ManualSolarFace(panelCount: 5, panelWatts: 400, tiltDegrees: 0)
        let manual = ManualSolarLayout(systems: [
            ManualSolarSystem(inverterAcKw: 4, faces: [face]),
            ManualSolarSystem(faces: [other])
        ])
        let record = SolarLayoutRecord(location: locA, manualLayout: manual)
        guard case let .enabled(_, layout, _) = record.response(historyEnabled: true) else {
            Issue.record("Expected a manual forecast")
            return
        }
        let forecast = try #require(layout)
        #expect(forecast.isManual)
        #expect(forecast.acClipKw == nil)
        #expect(forecast.planes == [
            SolarLayoutPlane(azimuth: 0, tilt: 20, dcKwp: 4),
            SolarLayoutPlane(azimuth: 180, tilt: 0, dcKwp: 2)
        ])
    }

    static func layout(label: String = "Original 2016 install") -> ManualSolarLayout {
        ManualSolarLayoutFixtures.layout(label: label)
    }
}
