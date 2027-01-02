import Foundation
import PWUsageDayChart

extension MobileLivePowerResponse.Live: SparklineLivePower {}

extension PowerSparklines {
    public static func recent(
        day: SiteDayRecord,
        live: MobileLivePowerResponse.Live? = nil,
        liveAt: Date? = nil,
        solarForecast: [SolarForecastInterval] = [],
        windowSlots: Int = defaultRecentWindowSlots
    ) -> Self {
        guard let flowDay = EnergyFlowDay(record: day) else { return .empty }
        return recent(
            day: flowDay,
            live: live,
            liveAt: liveAt,
            solarForecast: solarForecast,
            windowSlots: windowSlots
        )
    }

    public static func daySoFar(
        day: SiteDayRecord,
        solarForecast: [SolarForecastInterval] = [],
        maxPoints: Int = defaultDayMaxPoints
    ) -> Self {
        guard let flowDay = EnergyFlowDay(record: day) else { return .empty }
        return daySoFar(day: flowDay, solarForecast: solarForecast, maxPoints: maxPoints)
    }

    public static func batteryCharge(
        day: SiteDayRecord,
        currentCharge: Double? = nil,
        currentChargeAt: Date? = nil,
        maxPoints: Int = defaultDayMaxPoints
    ) -> PowerSparkline? {
        guard let flowDay = EnergyFlowDay(record: day) else { return nil }
        return batteryCharge(
            day: flowDay,
            currentCharge: currentCharge,
            currentChargeAt: currentChargeAt,
            maxPoints: maxPoints
        )
    }
}
