import Foundation
@testable import PWUsageSavings
import SavingsTestSupport
import Testing

extension SavingsTestFixtures {
    static func makeDay(
        _ dayString: String,
        solar: [Float?],
        load: [Float?],
        grid: [Float?],
        battery: [Float?]? = nil
    ) throws -> EnergyFlowDay {
        let parts = dayString.split(separator: "-").compactMap { Int($0) }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try #require(TimeZone(identifier: "UTC"))
        let start = try #require(cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])))
        return EnergyFlowDay(
            day: dayString,
            dayStart: start,
            solarWh: solar,
            loadWh: load,
            gridWh: grid,
            batteryWh: battery ?? Array(repeating: Float?(0), count: grid.count),
            batterySoc: Array(repeating: nil, count: grid.count)
        )
    }

    static func makeUTCDate(year: Int, month: Int, day: Int, hour: Int) throws -> Date {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try #require(TimeZone(identifier: "UTC"))
        return try #require(cal.date(from: DateComponents(year: year, month: month, day: day, hour: hour)))
    }

    static func makeTimeline(
        actualBuy: Double,
        actualSell: Double,
        refBuy: Double,
        refSell: Double,
        actualEffectiveFrom: String = "2020-01-01",
        refEffectiveFrom: String = "2020-01-01"
    ) -> SiteTariffsTimelineResponse {
        let actualPeriod = makeFlatPeriod(
            id: 1,
            name: "Actual",
            buyRate: actualBuy,
            sellRate: actualSell,
            effectiveFrom: actualEffectiveFrom
        )
        let refPeriod = makeFlatPeriod(
            id: 2,
            name: "Reference",
            buyRate: refBuy,
            sellRate: refSell,
            effectiveFrom: refEffectiveFrom
        )
        return makeTimeline(actual: [actualPeriod], reference: [refPeriod])
    }

    static func makeTimeline(
        actual: [TariffPeriodDTO], reference: [TariffPeriodDTO], timezone: String = "UTC"
    ) -> SiteTariffsTimelineResponse {
        SiteTariffsTimelineResponse(
            version: 2,
            siteId: "site-1",
            timezone: timezone,
            currency: "USD",
            periods: actual,
            referencePeriods: reference,
            battery: nil,
            reattribution: nil,
            holidayDates: [],
            teslaSync: TeslaSyncDTO(
                latestTariffId: nil,
                latestTariffName: nil,
                latestUpdatedAt: nil,
                activeManualUpdatedAt: nil,
                differsFromActiveManual: false, syncAvailable: false, syncUnavailableReason: nil, lastSync: nil
            )
        )
    }
}
