import PWUsageCore
import SwiftUI

/// One day of flows from the phone's history store, or a forecast for a day up to a week ahead. A `nil`
/// date is today. The next arrow walks forward a day at a time, the previous arrow back toward today;
/// past days are not built yet, so the previous arrow stays hidden on today.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @State private var date: Date?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(coordinator: DashboardCoordinator, date: Date? = nil) {
        _coordinator = ObservedObject(wrappedValue: coordinator)
        _date = State(initialValue: date)
    }

    private var timeZone: TimeZone {
        coordinator.siteTimeZone ?? .current
    }

    private var forecast: [SolarForecastInterval] {
        coordinator.solarForecastPublication?.intervals ?? []
    }

    /// The date after local midnight: a "tomorrow" that became today is today again.
    private func shownDate(at now: Date) -> Date? {
        DayEnergyNavigation.resolved(date, now: now, timeZone: timeZone)
    }

    private func futureModel(for date: Date?) -> DayChartModel? {
        date.map {
            DayChartModel(
                futureDayStart: $0, forecast: forecast, usualUse: coordinator.householdPattern, timeZone: timeZone
            )
        }
    }

    private var model: DayChartModel? {
        coordinator.todayFlowDay.map {
            DayChartModel(
                day: $0, forecast: coordinator.solarForecastPublication?.intervals ?? [],
                now: coordinator.now(), timeZone: timeZone
            )
        }
    }

    var body: some View {
        // Re-checks each minute so a screen left open across midnight moves on to today.
        TimelineView(.periodic(from: .now, by: 60)) { _ in
            content(shownDate: shownDate(at: coordinator.now()))
        }
    }

    private func content(shownDate date: Date?) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                dateHeader(date)
                if let futureModel = futureModel(for: date) {
                    futureContent(futureModel)
                } else if let model, model.hasReadings {
                    StatusCard {
                        DayEnergyChart(model: model, timeZone: timeZone, rateBands: coordinator.todayRateBands)
                    }
                    totals(model.totals)
                } else {
                    EmptyCard(symbol: "chart.xyaxis.line", title: "No energy data yet",
                              message: "Today's readings appear here once your Powerwall reports them.")
                }
            }
            .padding(16)
            .frame(maxWidth: SectionTheme.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        .background(SectionTheme.groupedBackground)
        .navigationTitle(DayEnergyNavigation.title(for: date, timeZone: timeZone))
        .navigationBarTitleDisplayMode(.inline)
        .task { await coordinator.dayScreenAppeared() }
        .accessibilityIdentifier("day.screen")
    }

    @ViewBuilder private func futureContent(_ model: DayChartModel) -> some View {
        if let expected = model.expectedTotals, !model.forecast.isEmpty {
            StatusCard {
                DayEnergyChart(model: model, timeZone: timeZone)
            }
            tileGrid(DayEnergyPresentation.expectedTiles(expected))
        } else {
            EmptyCard(symbol: "sun.max", title: "No forecast yet",
                      message: "The solar forecast for this day appears here once it is available.")
        }
    }

    private func dateHeader(_ date: Date?) -> some View {
        HStack {
            arrow("chevron.left", label: "Previous day", step: -1, from: date,
                  isShown: DayEnergyNavigation.canStepBack(from: date, now: coordinator.now(), timeZone: timeZone))
            Spacer()
            Text(date ?? coordinator.now(), format: Date.FormatStyle(timeZone: timeZone).weekday(.wide).month().day())
                .font(.headline)
            Spacer()
            arrow("chevron.right", label: "Next day", step: 1, from: date,
                  isShown: DayEnergyNavigation.canStepForward(from: date, now: coordinator.now(), timeZone: timeZone))
        }
    }

    private func arrow(_ symbol: String, label: String, step: Int, from date: Date?, isShown: Bool) -> some View {
        Button {
            self.date = DayEnergyNavigation.stepped(date, by: step, now: coordinator.now(), timeZone: timeZone)
        } label: {
            Image(systemName: symbol).padding(8).contentShape(Rectangle())
        }
        .accessibilityLabel(label)
        .accessibilityIdentifier("day.arrow.\(step > 0 ? "next" : "previous")")
        .opacity(isShown ? 1 : 0)
        .disabled(!isShown)
        .accessibilityHidden(!isShown)
    }

    @ViewBuilder private func totals(_ totals: DayEnergyTotals) -> some View {
        tileGrid(TodayEnergyPresentation.tiles(
            homeKwh: totals.loadWh / 1000, solarKwh: totals.solarWh / 1000,
            gridNetKwh: (totals.importWh - totals.exportWh) / 1000,
            batteryNetKwh: (totals.dischargeWh - totals.chargeWh) / 1000
        ))
    }

    @ViewBuilder private func tileGrid(_ tiles: [MetricTile]) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 10) { ForEach(tiles.indices, id: \.self) { tiles[$0] } }
        } else {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                ForEach(tiles.indices, id: \.self) { tiles[$0] }
            }
        }
    }
}
