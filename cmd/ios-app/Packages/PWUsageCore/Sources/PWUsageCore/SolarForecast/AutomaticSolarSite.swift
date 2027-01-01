import Foundation

/// The automatic provider requires both a location and an installed layout.
/// Authorization, history access and refresh cadence remain caller decisions.
public struct AutomaticSolarSite: Sendable {
    public let scope: SolarForecastSiteScope
    private let location: SolarHomeLocation
    private let layout: SolarLayout

    public init?(scope: SolarForecastSiteScope, status: MobileSolarLayoutResponse?) {
        guard case .enabled(let location?, let layout?, _) = status else { return nil }
        self.scope = scope
        self.location = location
        self.layout = layout
    }

    /// Cover the rest of today and all of tomorrow in the home's local clock.
    public func request(at start: Date, timeZone: TimeZone, manual: Bool) -> SolarForecastRequest? {
        let end = SiteTimeZone(timeZone).startOfDay(addingDays: 2, to: start)
        guard end > start else { return nil }
        return SolarForecastRequest(
            scope: scope, siteTimeZone: timeZone, window: DateInterval(start: start, end: end),
            manual: manual, layout: layout, location: location, automaticOnly: true
        )
    }
}
