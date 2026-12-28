import PWUsageCore
import SwiftUI

extension DashboardView {
    func wideTotals(_ tiles: [MetricTile], through: Date) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if !showsConnectionCard {
                let time = DashboardPresentation.date(through, timeZoneIdentifier: siteTimeZone,
                                                      dateStyle: .none, timeStyle: .short)
                Label("Energy through \(time)", systemImage: "clock")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            ForEach(Array(stride(from: 0, to: tiles.count, by: 2)), id: \.self) { start in
                HStack(spacing: 10) {
                    ForEach(start ..< min(start + 2, tiles.count), id: \.self) { index in
                        expandedTile(tiles[index])
                    }
                }
            }
        }
    }

    private func expandedTile(_ source: MetricTile) -> MetricTile {
        var tile = source
        tile.fillsHeight = true
        return tile
    }

    @ViewBuilder func homeChart(expanded: Bool) -> some View {
        if let day = coordinator.todayFlowDay, let timeZone = TimeZone(identifier: siteTimeZone) {
            let model = DayChartModel(
                day: day, forecast: coordinator.solarForecastPublication?.intervals ?? [],
                now: coordinator.now(), timeZone: timeZone
            )
            if model.hasReadings {
                if expanded {
                    HomePowerChart(coordinator: coordinator, model: model, timeZone: timeZone)
                } else {
                    NavigationLink {
                        DayEnergyView(coordinator: coordinator)
                    } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            Divider()
                            HStack {
                                Text(showsConnectionCard ? "Saved energy chart" : "Today's chart")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                                    .accessibilityHidden(true)
                            }
                            DayEnergyChart(
                                model: model,
                                timeZone: timeZone,
                                compact: true,
                                rateBands: coordinator.todayRateBands
                            )
                        }
                        .padding(.top, 12)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Opens the energy chart")
                    .accessibilityIdentifier("home.today.chart")
                }
            }
        }
    }
}

private struct HomePowerChart: View {
    let coordinator: DashboardCoordinator
    let model: DayChartModel
    let timeZone: TimeZone
    @State private var filter = DayChartFilter.all

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(coordinator.livePowerNeedsConnection ? "Saved power" : "Today’s power")
                    .font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                NavigationLink {
                    DayEnergyView(coordinator: coordinator)
                } label: {
                    Label("Explore days", systemImage: "calendar")
                }
                .accessibilityIdentifier("home.today.chart")
            }
            CardContainer {
                DayEnergyChart(model: model, timeZone: timeZone, rateBands: coordinator.todayRateBands, filter: $filter,
                               isDashboard: true)
            }
        }
    }
}
