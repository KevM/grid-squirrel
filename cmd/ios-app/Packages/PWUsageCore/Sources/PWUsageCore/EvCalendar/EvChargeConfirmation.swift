/// The server returns both results of confirming a detected charge in the same response.
public struct EvChargeConfirmation: Decodable, Sendable {
    public let forecast: EvCalendarForecast
    public let jobs: [SiteJob]

    public init(forecast: EvCalendarForecast, jobs: [SiteJob]) {
        self.forecast = forecast
        self.jobs = jobs
    }
}
