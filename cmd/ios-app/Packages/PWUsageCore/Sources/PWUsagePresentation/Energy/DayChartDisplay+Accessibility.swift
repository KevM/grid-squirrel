import PWUsageCore

extension DayChartDisplay {
    func accessibilitySummary(dayLabel: String) -> String {
        guard let expected = model.expectedTotals else {
            return DayEnergyPresentation.accessibilitySummary(totals: model.totals, dayLabel: dayLabel)
        }
        return DayEnergyPresentation.accessibilitySummary(expected: expected, weekday: dayLabel)
    }
}
