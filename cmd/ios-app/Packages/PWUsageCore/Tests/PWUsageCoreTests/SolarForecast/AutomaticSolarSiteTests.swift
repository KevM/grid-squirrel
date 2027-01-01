import Foundation
import PWUsageCore
import Testing

@Suite("Automatic solar site")
struct AutomaticSolarSiteTests {
    let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site")
    let location = SolarHomeLocation(latitude: 43.39, longitude: -87.87, source: .device)
    let layout = SolarLayout(
        planes: [SolarLayoutPlane(azimuth: 180, tilt: 30, dcKwp: 5)], acClipKw: nil,
        confidence: .high, detectedAt: Date(timeIntervalSince1970: 1_800_000_000)
    )

    private func site() throws -> AutomaticSolarSite {
        try #require(AutomaticSolarSite(scope: scope,
                                        status: .enabled(location: location, layout: layout, reason: nil)))
    }

    @Test("Missing setup cannot request weather")
    func incomplete() {
        let statuses: [MobileSolarLayoutResponse?] = [
            nil, .disabled, .enabled(location: nil, layout: layout, reason: .needsLocation),
            .enabled(location: location, layout: nil, reason: nil)
        ]
        for status in statuses {
            #expect(AutomaticSolarSite(scope: scope, status: status) == nil)
        }
    }

    @Test("Both refresh modes retain the site, layout and automatic provider", arguments: [true, false])
    func requestMode(manual: Bool) throws {
        let site = try site()
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let request = try #require(site.request(at: now, timeZone: .gmt, manual: manual))
        #expect(request.scope == scope)
        #expect(request.layout == layout)
        #expect(request.location == location)
        #expect(request.manual == manual)
        #expect(request.automaticOnly)
        #expect(request.window.start == now)
    }

    @Test("The two-day window follows daylight saving changes", arguments: [3, 11])
    func daylightSaving(month: Int) throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/Chicago"))
        let day = month == 3 ? 13 : 6
        let start = try #require(calendar.date(from: DateComponents(year: 2027, month: month, day: day, hour: 12)))
        let site = try site()
        let request = try #require(site.request(at: start, timeZone: calendar.timeZone, manual: false))
        let end = calendar.dateComponents([.day, .hour, .minute], from: request.window.end)
        #expect(end.day == day + 2)
        #expect(end.hour == 0)
        #expect(end.minute == 0)
        #expect(request.window.duration == (month == 3 ? 35.0 : 37.0) * 3600)
    }
}
