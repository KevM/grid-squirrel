import PWUsageCore
import SwiftUI

extension DashboardView {
    /// The forecast week from tomorrow, against usual use; nil until a forecast covers tomorrow or later.
    func weekSolarOutlook() -> (outlook: WeekSolarOutlook, timeZone: TimeZone)? {
        guard let publication = coordinator.solarForecastPublication,
              let timeZone = coordinator.knownSiteTimeZone,
              let outlook = WeekSolarOutlook(
                  intervals: publication.intervals, usualDailyUseKwh: coordinator.usualDailyUseKwh,
                  timeZone: timeZone, now: coordinator.now()
              ) else { return nil }
        return (outlook, timeZone)
    }

    /// "Next 7 days" under Today. A minute timeline re-anchors it, so after local midnight it starts at the
    /// new tomorrow rather than keeping a stale bar.
    @ViewBuilder var weekSolarSection: some View {
        TimelineView(.periodic(from: .now, by: 60)) { _ in
            if let week = weekSolarOutlook() {
                VStack(alignment: .leading, spacing: 12) {
                    sectionHeading("Next 7 days")
                    WeekSolarCard(outlook: week.outlook, coordinator: coordinator, timeZone: week.timeZone)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("home.weekSolar.section")
            }
        }
    }
}
