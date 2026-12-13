import PWUsageCore
import SwiftUI

extension DashboardView {
    typealias WeekSolar = (outlook: WeekSolarOutlook, timeZone: TimeZone)

    /// The forecast week from tomorrow, against usual use; nil until a forecast covers tomorrow or later.
    /// `tick` is the minute clock: body passes it so the week re-anchors to the new tomorrow after local
    /// midnight, and the card and its grid row come and go together.
    func weekSolarOutlook(tick _: Date) -> WeekSolar? {
        guard let publication = coordinator.solarForecastPublication,
              let timeZone = coordinator.knownSiteTimeZone,
              let outlook = WeekSolarOutlook(
                  intervals: publication.intervals, usualDailyUseKwh: coordinator.usualDailyUseKwh,
                  timeZone: timeZone, now: coordinator.now()
              ) else { return nil }
        return (outlook, timeZone)
    }

    /// "Next 7 days" under Today.
    func weekSolarSection(_ week: WeekSolar) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeading("Next 7 days")
            WeekSolarCard(outlook: week.outlook, coordinator: coordinator, timeZone: week.timeZone)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.weekSolar.section")
    }
}
