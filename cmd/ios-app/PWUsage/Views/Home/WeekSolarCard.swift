import Charts
import PWUsageCore
import SwiftUI

/// The Home "Next 7 days" card: one bar per forecast day in the solar colour, lighter the less Smart Shift
/// trusts that day's forecast, with a dark tick at the household's usual daily use. Each bar opens that day's screen.
struct WeekSolarCard: View {
    let outlook: WeekSolarOutlook
    let coordinator: DashboardCoordinator
    let timeZone: TimeZone

    /// The legend's steps: one swatch per distinct trust tier, lightest last.
    private static let certaintyTiers = Array(Set(LoadTimingForecastEstimator.forecastDayWeights)).sorted(by: >)
    private static let chartHeight: CGFloat = 150
    /// The tick's thickness as a share of the tallest value, so it reads as a line at any scale.
    private static let tickShare = 0.025

    /// The bar's category: the day itself, so two days never merge however the weekday is abbreviated.
    private static func key(_ day: WeekSolarOutlook.Day) -> String {
        String(day.dayStart.timeIntervalSince1970)
    }

    private var peak: Double {
        max(outlook.days.map(\.solarKwh).max() ?? 0, outlook.usualDailyUseKwh ?? 0)
    }

    private var weekdayFormat: Date.FormatStyle {
        Date.FormatStyle(timeZone: timeZone).weekday(.abbreviated)
    }

    var body: some View {
        StatusCard {
            VStack(alignment: .leading, spacing: 12) {
                Text(DashboardPresentation.weekSolarSummary(outlook))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                chart
                legend
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(DashboardPresentation.weekSolarAccessibilitySummary(outlook))
        .accessibilityIdentifier("home.weekSolar")
    }

    private var chart: some View {
        Chart {
            ForEach(outlook.days, id: \.dayStart) { day in
                BarMark(x: .value("Day", Self.key(day)),
                        y: .value("Solar kWh", day.solarKwh))
                    .foregroundStyle(DayChartSeries.solar.color.opacity(day.forecastWeight))
                    .annotation(position: .top, spacing: 2) {
                        Text(Int(day.solarKwh.rounded()), format: .number)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
            }
            usualTicks
        }
        .chartYScale(domain: 0 ... max(peak, 1) * 1.15)
        .chartYAxis(.hidden)
        .chartXAxis {
            AxisMarks { value in
                AxisValueLabel {
                    if let key = value.as(String.self), let day = outlook.days.first(where: { Self.key($0) == key }) {
                        Text(day.dayStart, format: weekdayFormat)
                    }
                }
            }
        }
        .frame(height: Self.chartHeight)
        .accessibilityHidden(true)
        .overlay { barLinks }
    }

    /// One tick across each bar at the usual daily use; hidden when history is too thin to know it.
    @ChartContentBuilder private var usualTicks: some ChartContent {
        if let usual = outlook.usualDailyUseKwh, usual > 0 {
            let half = max(peak, 1) * Self.tickShare / 2
            ForEach(outlook.days, id: \.dayStart) { day in
                BarMark(x: .value("Day", Self.key(day)),
                        yStart: .value("Usual use", usual - half), yEnd: .value("Usual use", usual + half))
                    .foregroundStyle(Color.primary)
            }
        }
    }

    /// Invisible links laid over the bars. Each day gets an equal share of the width: the y axis is
    /// hidden, so the plot spans the chart's full width, and the x labels sit below the bars.
    private var barLinks: some View {
        HStack(spacing: 0) {
            ForEach(outlook.days, id: \.dayStart) { day in
                NavigationLink {
                    DayEnergyView(coordinator: coordinator, date: day.dayStart)
                } label: {
                    Color.clear.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(DashboardPresentation.weekSolarDayLabel(
                    day, usualDailyUseKwh: outlook.usualDailyUseKwh, timeZone: timeZone
                ))
                .accessibilityHint("Opens the forecast for this day")
            }
        }
    }

    private var legend: some View {
        HStack(spacing: 14) {
            legendItem("Solar forecast") {
                RoundedRectangle(cornerRadius: 2).fill(DayChartSeries.solar.color).frame(width: 10, height: 10)
            }
            if outlook.usualDailyUseKwh != nil {
                legendItem("Usual daily use") {
                    Capsule().fill(Color.primary).frame(width: 14, height: 3)
                }
            }
            if outlook.days.contains(where: \.isFaded) {
                legendItem("Less certain further out") {
                    HStack(spacing: 1) {
                        ForEach(Self.certaintyTiers, id: \.self) { weight in
                            Rectangle().fill(DayChartSeries.solar.color.opacity(weight)).frame(width: 5, height: 10)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 2))
                }
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .accessibilityHidden(true)
    }

    private func legendItem(_ title: String, @ViewBuilder swatch: () -> some View) -> some View {
        HStack(spacing: 5) {
            swatch()
            Text(title)
        }
    }
}
