import PWUsageCore

/// A gap belongs immediately above the older plan. Pair fixed comparisons with that
/// plan’s dates regardless of its position in the response.
struct TariffTimelineRow: Identifiable {
    let details: TariffPeriodPresentation
    let gap: String?
    let comparisons: [FixedComparisonRow]
    let canRestore: Bool
    var id: Int { details.period.periodId }

    static func rows(in data: SiteTariffsTimelineResponse) -> [Self] {
        var newer: TariffPeriodDTO?
        return data.periods.sorted { $0.effectiveFrom > $1.effectiveFrom }.map { period in
            defer { newer = period }
            return Self(
                details: TariffPeriodPresentation(period: period, estimates: data.estimates),
                gap: newer.flatMap { RatePlanTimelineFormatting.gapDescription(newer: $0, older: period) },
                comparisons: FixedComparisonPairing.rows(
                    for: (period.effectiveFrom, period.effectiveTo), references: data.referencePeriods
                ),
                canRestore: RatePlanSourcePresentation.canRestoreTesla(period, in: data)
            )
        }
    }
}
