import Foundation
import PWUsageCore

extension MobileLoadPlanningContextResponse {
    static func fixture(
        siteID: String,
        timeZone: String = "UTC",
        asOf: Date,
        usableDayCount: Int = 14,
        sampleCount: Int = 14,
        coverage: Double = 1,
        availability: MobileLoadPlanningContextResponse.Availability = .available,
        unavailableReason: String? = nil
    ) -> Self {
        Self(
            version: 1,
            site: Site(id: siteID, timezone: timeZone),
            units: Units(power: "kW", localMinute: "minute-of-day"),
            asOf: asOf,
            availability: availability,
            unavailableReason: unavailableReason,
            usableDayCount: usableDayCount,
            historyStart: asOf.addingTimeInterval(-14 * 24 * 60 * 60),
            historyEnd: asOf.addingTimeInterval(-60),
            slots: (0 ..< 48).map {
                Slot(localMinute: $0 * 30, homeKw: 1, batteryNetChargeKw: 0, sampleCount: sampleCount,
                     coverage: coverage)
            }
        )
    }
}
