import PWUsageCore
import SwiftUI

/// A plan's name, an optional source line, and each season's time windows with their buy and sell rates.
struct TeslaSyncPlanRows: View {
    let name: String
    let seasons: [TariffSeasonInput]
    let currency: String
    var detail: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name).font(.headline)
            if let detail {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            ForEach(Array(seasons.enumerated()), id: \.offset) { _, season in
                TeslaSyncSeasonRows(season: season, currency: currency)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .contain)
    }
}

private struct TeslaSyncSeasonRows: View {
    let season: TariffSeasonInput
    let currency: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            let months = RatePlanTimelineFormatting.seasonMonthLabel(
                fromMonth: season.fromMonth, toMonth: season.toMonth
            )
            Text("\(season.name) · \(months)")
                .font(.subheadline.weight(.semibold))
            windowLines("Weekdays", windows: season.weekdayPeriods)
            windowLines("Weekends", windows: season.weekendPeriods)
        }
    }

    @ViewBuilder
    private func windowLines(_ day: String, windows: [TimePeriodWindowInput]) -> some View {
        if !windows.isEmpty {
            Text(day)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            ForEach(Array(windows.enumerated()), id: \.offset) { _, window in
                Text(RateFormatting.windowText(window, currency: currency))
                    .font(.caption.monospacedDigit())
            }
        }
    }
}
