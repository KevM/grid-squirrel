import PWUsageBilling

package enum SavingsTestFixtures {
    package static func withReference(
        timeline: SiteTariffsTimelineResponse,
        buyRate: Double,
        sellRate: Double
    ) -> SiteTariffsTimelineResponse {
        let refPeriod = makeFlatPeriod(id: 99, name: "Reference", buyRate: buyRate, sellRate: sellRate)
        return SiteTariffsTimelineResponse(
            version: timeline.version,
            siteId: timeline.siteId,
            timezone: timeline.timezone,
            currency: timeline.currency,
            periods: timeline.periods,
            referencePeriods: [refPeriod],
            battery: timeline.battery,
            reattribution: timeline.reattribution,
            holidayDates: timeline.holidayDates,
            teslaSync: timeline.teslaSync
        )
    }

    package static func makeFlatPeriod(
        id: Int,
        name: String,
        buyRate: Double,
        sellRate: Double,
        effectiveFrom: String = "2020-01-01",
        effectiveTo: String? = nil,
        source: TariffSource = .manual
    ) -> TariffPeriodDTO {
        let window = TimePeriodWindowInput(
            touName: .offPeak,
            fromHour: 0,
            fromMinute: 0,
            toHour: 24,
            toMinute: 0,
            buyRate: buyRate,
            sellRate: sellRate
        )
        let season = TariffSeasonInput(
            name: "All Year",
            fromMonth: 1,
            toMonth: 12,
            weekdayPeriods: [window],
            weekendPeriods: [window]
        )
        return TariffPeriodDTO(
            periodId: id,
            tariffId: id * 10,
            name: name,
            version: 1,
            source: source,
            effectiveFrom: effectiveFrom,
            effectiveTo: effectiveTo,
            isCurrentToday: true,
            updatedBy: nil,
            seasons: [season]
        )
    }
}
