import PWUsageCore
import SwiftUI

struct DayCacheKey: Hashable {
    let siteID: String
    let dayStart: Date
}

/// One day of energy flows from the phone's history store (or fetched on demand for past days),
/// with a top-bar calendar picker, animated swipe navigation, pinch-to-zoom, collapsible Energy and
/// Battery SoC charts, compact metric toggle tiles in portrait, and full-bleed floating chrome in landscape.
/// Days after today, up to `DayEnergyNavigation.maxDaysAhead`, show the solar forecast and the household's
/// usual use instead of readings.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.dismiss) private var dismiss

    /// `nil` tracks today reactively as readings arrive; non-nil holds another site-local day's midnight,
    /// a past day or a future one.
    @State var selectedDayStart: Date?
    @State var dayCache: [DayCacheKey: EnergyFlowDay] = [:]
    @State var isLoadingPastDay = false
    @State private var chartFilter = DayChartFilter.all
    @AppStorage("dayChart.showPowerChart") private var isPowerExpanded = true
    @AppStorage("dayChart.showBatterySoc") private var isSocExpanded = true
    @State private var isShowingDatePicker = false
    /// `-1` moving to an earlier day (slide in from leading), `+1` moving later (slide in from trailing).
    @State var transitionDirection = 0
    @State var swipeOffset: CGFloat = 0
    @State var landscapeSelectedTime: Date?
    @State var landscapeVisibleRange: ClosedRange<Date>?
    /// Bumped each minute so the day labels and the Today button follow local midnight.
    @State var clockTick = Date()

    init(coordinator: DashboardCoordinator, date: Date? = nil) {
        _coordinator = ObservedObject(wrappedValue: coordinator)
        _selectedDayStart = State(initialValue: date)
    }

    private var isLandscape: Bool { verticalSizeClass == .compact }
    private var usesFullBleedLandscape: Bool { isLandscape && !dynamicTypeSize.isAccessibilitySize }

    var timeZone: TimeZone {
        coordinator.siteTimeZone ?? .current
    }

    var siteCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        return calendar
    }

    var todayStart: Date {
        siteCalendar.startOfDay(for: coordinator.now())
    }

    var activeDayStart: Date {
        selectedDayStart ?? todayStart
    }

    var isViewingToday: Bool {
        selectedDayStart == nil || siteCalendar.isDate(activeDayStart, inSameDayAs: todayStart)
    }

    /// A day after today: it has a forecast rather than readings.
    var isViewingFuture: Bool {
        !isViewingToday && activeDayStart > todayStart
    }

    var activeCacheKey: DayCacheKey {
        DayCacheKey(siteID: coordinator.selectedSiteID, dayStart: activeDayStart)
    }

    private var activeDay: EnergyFlowDay? {
        if isViewingToday { return coordinator.todayFlowDay }
        return isViewingFuture ? nil : dayCache[activeCacheKey]
    }

    private var activeRateBands: [DayChartRateBand] {
        if isViewingToday { return coordinator.todayRateBands }
        return activeDay.map(coordinator.rateBands(for:)) ?? []
    }

    private var navTitle: String {
        DayEnergyPresentation.navigationTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var dateHeaderTitle: String {
        DayEnergyPresentation.dateHeaderTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var forecastIntervals: [SolarForecastInterval] {
        coordinator.solarForecastPublication?.intervals ?? []
    }

    private var model: DayChartModel? {
        if isViewingFuture {
            return DayChartModel(
                futureDayStart: activeDayStart,
                forecast: forecastIntervals,
                usualUse: coordinator.householdPattern,
                usualDailyUseKwh: coordinator.usualDailyUseKwh,
                timeZone: timeZone
            )
        }
        return activeDay.map {
            DayChartModel(
                day: $0,
                forecast: isViewingToday ? forecastIntervals : [],
                now: coordinator.now(),
                timeZone: timeZone
            )
        }
    }

    private var swipeCallbacks: DaySwipeCallbacks {
        DaySwipeCallbacks(onChanged: handleSwipeChanged, onEnded: handleSwipeEnded)
    }

    /// Whether there is something to draw: readings, or for a future day a forecast.
    private func showsChart(_ model: DayChartModel?) -> Bool {
        guard let model else { return false }
        if model.isFuture { return model.expectedTotals != nil && !model.forecast.isEmpty }
        return model.hasReadings
    }

    private var emptyCard: some View {
        if isViewingFuture {
            EmptyCard(
                symbol: "sun.max",
                title: "No forecast yet",
                message: "The solar forecast for this day appears here once it is available."
            )
        } else {
            EmptyCard(
                symbol: "chart.xyaxis.line",
                title: isViewingToday ? "No energy data yet" : "No energy data",
                message: isViewingToday
                    ? "Today's readings appear here once your Powerwall reports them."
                    : "No readings were recorded for \(dateHeaderTitle)."
            )
        }
    }

    private var landscapeReadout: DayEnergyPresentation.Readout? {
        guard let model, let time = landscapeSelectedTime else { return nil }
        return DayEnergyPresentation.readout(
            selection: model.selection(at: time),
            timeZone: timeZone,
            visibleSeries: chartFilter.visibleSeries,
            includeForecast: chartFilter.showsSolarForecast
        )
    }

    private var landscapeZoomText: String? {
        guard let range = landscapeVisibleRange else { return nil }
        let style = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: timeZone)
        return "\(range.lowerBound.formatted(style)) – \(range.upperBound.formatted(style))"
    }

    var body: some View {
        Group {
            if usesFullBleedLandscape {
                landscapeFullBleedBody
            } else if dynamicTypeSize.isAccessibilitySize {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) { dayContent(fillsHeight: false) }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
            } else {
                dayContent(fillsHeight: true)
                    .id(activeDayStart)
                    .transition(dayTransition)
                    .offset(x: swipeOffset)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .frame(maxWidth: SectionTheme.maxContentWidth, maxHeight: .infinity)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
            }
        }
        .background(usesFullBleedLandscape ? Color(.systemBackground) : SectionTheme.groupedBackground)
        .toolbar(.hidden, for: .tabBar)
        .toolbar(usesFullBleedLandscape ? .hidden : .visible, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                datePickerTitleButton
            }
            if !isViewingToday {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Today") { selectDay(todayStart, animated: true) }
                }
            }
        }
        .sheet(isPresented: $isShowingDatePicker) {
            datePickerSheet
        }
        .task(id: coordinator.selectedSiteID) { await coordinator.dayScreenAppeared() }
        .task(id: activeCacheKey) { await loadActiveAndAdjacentDays() }
        .onChange(of: activeCacheKey) { _, _ in
            landscapeSelectedTime = nil
            landscapeVisibleRange = nil
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                minuteElapsed()
            }
        }
        .accessibilityIdentifier("day.screen")
    }

    private var landscapeFullBleedBody: some View {
        VStack(spacing: 4) {
            DayLandscapeTopBar(
                navTitle: navTitle,
                dateAccessibilityLabel: dateHeaderTitle,
                isViewingToday: isViewingToday,
                totals: model?.hasReadings == true ? model?.totals : nil,
                filter: $chartFilter,
                readout: landscapeReadout,
                zoomedRangeText: landscapeZoomText,
                onBack: { dismiss() },
                onOpenDatePicker: { isShowingDatePicker = true },
                onJumpToToday: { selectDay(todayStart, animated: true) },
                onResetZoom: { landscapeVisibleRange = nil }
            )
            landscapeChartCanvas
                .id(activeDayStart)
                .transition(dayTransition)
                .offset(x: swipeOffset)
                .clipped()
        }
        .padding(.horizontal, 8)
        .padding(.top, 4)
        .padding(.bottom, 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var landscapeChartCanvas: some View {
        if !isViewingToday, activeDay == nil, isLoadingPastDay {
            ProgressView("Loading day…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let model, showsChart(model) {
            DayEnergyChart(
                model: model,
                timeZone: timeZone,
                rateBands: activeRateBands,
                dayLabel: navTitle,
                filter: $chartFilter,
                isPowerExpanded: $isPowerExpanded,
                isSocExpanded: $isSocExpanded,
                showsHeaderBar: false,
                fillsHeight: true,
                socHeight: 62,
                externalSelectedTime: $landscapeSelectedTime,
                externalVisibleRange: $landscapeVisibleRange,
                swipe: swipeCallbacks
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            emptyCard
                .simultaneousGesture(fallbackSwipeGesture)
        }
    }

    /// Marks a future day as a forecast, lighter on the days Smart Shift trusts less, matching the week card.
    private var futureBadge: some View {
        let offset = DayEnergyNavigation.dayOffset(of: activeDayStart, now: coordinator.now(), timeZone: timeZone)
        return Label(DayEnergyPresentation.futureBadge(dayOffset: offset), systemImage: "sun.haze")
            .font(.caption.weight(.semibold))
            .foregroundStyle(DayChartSeries.solar.color)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(
                DayChartSeries.solar.color.opacity(0.15 * WeekSolarOutlook.forecastWeight(dayOffset: offset)),
                in: Capsule()
            )
            .accessibilityIdentifier("day.futureBadge")
    }

    private var datePickerTitleButton: some View {
        Button {
            isShowingDatePicker = true
        } label: {
            HStack(spacing: 4) {
                Text(navTitle)
                    .font(.headline)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(dateHeaderTitle)
        .accessibilityHint("Opens a calendar to pick a day")
        .accessibilityIdentifier("day.datePickerButton")
    }

    @ViewBuilder private func dayContent(fillsHeight: Bool) -> some View {
        if !isViewingToday, activeDay == nil, isLoadingPastDay {
            StatusCard {
                ProgressView("Loading day…")
                    .frame(maxWidth: .infinity, maxHeight: fillsHeight ? .infinity : 280)
            }
        } else if let model, showsChart(model) {
            VStack(alignment: .leading, spacing: 12) {
                if model.isFuture { futureBadge }
                StatusCard {
                    DayEnergyChart(
                        model: model,
                        timeZone: timeZone,
                        rateBands: activeRateBands,
                        dayLabel: navTitle,
                        filter: $chartFilter,
                        isPowerExpanded: $isPowerExpanded,
                        isSocExpanded: $isSocExpanded,
                        fillsHeight: fillsHeight,
                        socHeight: 84,
                        swipe: swipeCallbacks
                    )
                }
                .frame(maxHeight: fillsHeight ? .infinity : nil)
                metricGrid(model)
                    .simultaneousGesture(fallbackSwipeGesture)
            }
        } else {
            emptyCard
                .simultaneousGesture(fallbackSwipeGesture)
        }
    }

    @ViewBuilder private func metricGrid(_ model: DayChartModel) -> some View {
        if let expected = model.expectedTotals {
            DayMetricToggleGrid(expected: expected, filter: $chartFilter)
        } else {
            DayMetricToggleGrid(totals: model.totals, filter: $chartFilter)
        }
    }

    private var datePickerSheet: some View {
        NavigationStack {
            DatePicker(
                "Select Day",
                selection: datePickerBinding,
                in: ...DayEnergyNavigation.latestDay(now: coordinator.now(), timeZone: timeZone),
                displayedComponents: .date
            )
            .datePickerStyle(.graphical)
            .environment(\.timeZone, timeZone)
            .environment(\.calendar, siteCalendar)
            .padding(.horizontal)
            .navigationTitle("Choose a Day")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if !isViewingToday {
                        Button("Today") {
                            selectDay(todayStart)
                            isShowingDatePicker = false
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { isShowingDatePicker = false }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private var datePickerBinding: Binding<Date> {
        Binding(
            get: { activeDayStart },
            set: { newDate in
                selectDay(newDate)
                isShowingDatePicker = false
            }
        )
    }
}
