import Foundation
import PWUsageSolarForecast
import Testing

@Suite("Open-Meteo weather conversion")
struct OpenMeteoWeatherTests {
    private static let layout = SolarLayout(
        planes: [.init(azimuth: 180, tilt: 25, dcKwp: 6)],
        acClipKw: nil, confidence: .high, detectedAt: nil)
    private static let location = SolarHomeLocation(latitude: 43, longitude: -88, source: .estimated)

    @Test("A weather reading covers the preceding UTC hour, with power evaluated at its midpoint")
    func precedingHour() throws {
        let json = """
        {"utc_offset_seconds":0,
         "hourly_units":{"time":"unixtime","shortwave_radiation":"W/m²",
                         "direct_normal_irradiance":"W/m²","diffuse_radiation":"W/m²"},
         "hourly":{"time":[1718992800],"shortwave_radiation":[850],
                   "direct_normal_irradiance":[800],"diffuse_radiation":[150]}}
        """
        let weather = try JSONDecoder().decode(OpenMeteoWeather.self, from: Data(json.utf8))
        let window = DateInterval(start: Date(timeIntervalSince1970: 1_718_989_200), duration: 3600)
        let intervals = try weather.intervals(layout: Self.layout, location: Self.location, window: window)
        let interval = try #require(intervals.first)
        #expect(interval.periodStart == window.start)
        #expect(interval.periodEnd == window.end)
        // Independent pvlib reference from the north_summer_south case, with 1% tolerance.
        #expect(abs(interval.powerKw - 4.926635505766) < 0.05)
        let hours = SolarForecast.utcHours(intervals)
        #expect(hours == [.init(hourStart: window.start, energyWh: interval.powerKw * 1000)])
    }

    @Test("Rejects duplicate timestamps, mismatched arrays and wrong units")
    func malformedWeather() throws {
        let stamp = 1_790_035_200.0
        let variants = [
            OpenMeteoWeatherHourly(time: [stamp, stamp], ghi: [0, 0], dni: [0, 0], dhi: [0, 0]),
            OpenMeteoWeatherHourly(time: [stamp], ghi: [], dni: [0], dhi: [0]),
            OpenMeteoWeatherHourly(time: [stamp], ghi: [-1], dni: [0], dhi: [0])]
        let units = ["time": "unixtime", "shortwave_radiation": "W/m²",
                     "direct_normal_irradiance": "W/m²", "diffuse_radiation": "W/m²"]
        let window = DateInterval(start: Date(timeIntervalSince1970: stamp - 3600), duration: 3600)
        for hourly in variants {
            let weather = OpenMeteoWeather(utcOffsetSeconds: 0, units: units, hourly: hourly)
            #expect(throws: OpenMeteoClientError.self) {
                try weather.intervals(layout: Self.layout,
                                      location: Self.location, window: window)
            }
        }
        let weather = OpenMeteoWeather(utcOffsetSeconds: 0, units: [:], hourly: variants[0])
        #expect(throws: OpenMeteoClientError.self) {
            try weather.intervals(layout: Self.layout,
                                  location: Self.location, window: window)
        }
    }
}
