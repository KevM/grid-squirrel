import PWUsageCore

enum FixedComparisonFixture {
    static func reference(
        name: String = "Standard Residential", from: String = "2024-01-01", to: String? = "2024-12-31",
        source: TariffSource = .estimated, rate: Double = 0.16
    ) -> TariffPeriodDTO {
        let window = TimePeriodWindowInput(
            touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: rate, sellRate: 0
        )
        let season = TariffSeasonInput(
            name: "All Year", fromMonth: 1, toMonth: 12, weekdayPeriods: [window], weekendPeriods: [window]
        )
        return TariffPeriodDTO(
            periodId: 1, tariffId: 1, name: name, version: 1, source: source, effectiveFrom: from,
            effectiveTo: to, isCurrentToday: false, updatedBy: nil, seasons: [season]
        )
    }

    static func row(_ reference: TariffPeriodDTO?, from: String = "2024-01-01", to: String? = "2024-12-31")
        -> FixedComparisonRow {
        FixedComparisonRow(from: from, to: to, reference: reference)
    }

    static func plan(
        _ label: String, kind: RatePlanKind? = .fixed, isDefault: Bool? = nil, rate: Double? = 0.16
    ) -> UtilityPlanDTO {
        let seasons = rate.map { rate -> [TariffSeasonInput] in
            let window = TimePeriodWindowInput(
                touName: .offPeak, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate: rate, sellRate: 0
            )
            return [TariffSeasonInput(
                name: "All Year", fromMonth: 1, toMonth: 12, weekdayPeriods: [window], weekendPeriods: [window]
            )]
        }
        return UtilityPlanDTO(
            label: label, name: "Plan \(label)", startDate: "2020-01-01", kind: kind, isDefault: isDefault,
            seasons: seasons
        )
    }
}
