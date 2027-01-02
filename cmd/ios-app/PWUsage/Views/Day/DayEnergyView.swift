import PWUsageCore
import SwiftUI

/// One day of energy flows from the phone's history store (or fetched on demand for past days),
/// with a top-bar calendar picker, animated swipe navigation, pinch-to-zoom, collapsible Energy and
/// Battery SoC charts, compact metric toggle tiles in portrait, and full-bleed floating chrome in landscape.
/// Days after today, up to `DayEnergyNavigation.maxDaysAhead`, show the solar forecast and the household's
/// usual use instead of readings.
struct DayEnergyView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss

    @State var browser: DayEnergyBrowser
    @State private var chartFilter = DayChartFilter.all
    @AppStorage("dayChart.showPowerChart") private var isPowerExpanded = true
    @AppStorage("dayChart.showBatterySoc") private var isSocExpanded = true
    @State private var isShowingDatePicker = false
    /// `-1` moving to an earlier day (slide in from leading), `+1` moving later (slide in from trailing).
    @State var transitionDirection = 0
    @State var swipeOffset: CGFloat = 0
    @State var landscapeSelectedTime: Date?
    @State var landscapeVisibleRange: ClosedRange<Date>?

    init(coordinator: DashboardCoordinator, date: Date? = nil) {
        _coordinator = ObservedObject(wrappedValue: coordinator)
        _browser = State(initialValue: DayEnergyBrowser(
            date: date, now: coordinator.now(), timeZone: coordinator.siteTimeZone ?? .current))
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

    private var request: DayHistoryRequest {
        browser.request(scope: .init(
            siteID: coordinator.selectedSiteID, generation: coordinator.siteGeneration, timeZone: timeZone))
    }

    private var activeDayStart: Date { request.day }
    private var isViewingToday: Bool { request.isToday }

    private var navTitle: String {
        DayEnergyPresentation.navigationTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var dateHeaderTitle: String {
        DayEnergyPresentation.dateHeaderTitle(for: activeDayStart, now: coordinator.now(), timeZone: timeZone)
    }

    private var content: DayEnergyScreen {
        DayEnergyScreen(
            request: request, history: browser.history, live: coordinator.todayFlowDay,
            intervals: coordinator.solar.publication?.intervals ?? [],
            pattern: coordinator.solar.householdPattern, dailyUse: coordinator.usualDailyUseKwh,
            todayBands: coordinator.todayRateBands, historicalBands: coordinator.rateBands(for:),
            now: coordinator.now()
        )
    }

    private var swipeCallbacks: DaySwipeCallbacks {
        DaySwipeCallbacks(onChanged: handleSwipeChanged, onEnded: handleSwipeEnded)
    }

    private var emptyCard: some View {
        let content = DayEnergyContent.empty(request, dateTitle: dateHeaderTitle)
        return EmptyCard(symbol: content.symbol, title: content.title, message: content.message)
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
                    .id(request)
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
                    Button("Today") { selectDay(nil, animated: true) }
                }
            }
        }
        .sheet(isPresented: $isShowingDatePicker) {
            datePickerSheet
        }
        .onChange(of: phase) {
            if phase == .active { browser.tick(now: coordinator.now(), timeZone: timeZone) }
        }
        .task(id: request.scope) { await coordinator.dayScreenAppeared() }
        .task(id: request) { [target = request] in
            await browser.load(target, current: { request == target }, fetch: { date in
                await coordinator.flowDay(for: date, timeZone: target.scope.timeZone)
            })
        }
        .onChange(of: request) { _, _ in
            landscapeSelectedTime = nil
            landscapeVisibleRange = nil
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled else { return }
                browser.tick(now: coordinator.now(), timeZone: timeZone)
            }
        }
        .accessibilityIdentifier("day.screen")
    }

    private var landscapeFullBleedBody: some View {
        let screen = content
        return VStack(spacing: 4) {
            DayLandscapeTopBar(
                navTitle: navTitle,
                dateAccessibilityLabel: dateHeaderTitle,
                isViewingToday: isViewingToday,
                totals: screen.measuredTotals,
                filter: $chartFilter,
                readout: screen.readout(at: landscapeSelectedTime, filter: chartFilter, timeZone: timeZone),
                zoomedRangeText: DayEnergyScreen.zoomLabel(landscapeVisibleRange, timeZone: timeZone),
                onBack: { dismiss() },
                onOpenDatePicker: { isShowingDatePicker = true },
                onJumpToToday: { selectDay(nil, animated: true) },
                onResetZoom: { landscapeVisibleRange = nil }
            )
            landscapeChartCanvas(screen)
                .id(request)
                .transition(dayTransition)
                .offset(x: swipeOffset)
                .clipped()
        }
        .padding(.horizontal, 8)
        .padding(.top, 4)
        .padding(.bottom, 2)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private func landscapeChartCanvas(_ screen: DayEnergyScreen) -> some View {
        switch screen {
        case .loading:
            ProgressView("Loading day…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .chart(let model, let bands):
            DayEnergyChart(
                model: model,
                timeZone: timeZone,
                rateBands: bands,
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
        case .empty:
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
        switch content {
        case .loading:
            StatusCard {
                ProgressView("Loading day…")
                    .frame(maxWidth: .infinity, maxHeight: fillsHeight ? .infinity : 280)
            }
        case .chart(let model, let bands):
            VStack(alignment: .leading, spacing: 12) {
                if model.isFuture { futureBadge }
                StatusCard {
                    DayEnergyChart(
                        model: model,
                        timeZone: timeZone,
                        rateBands: bands,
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
        case .empty:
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
                            selectDay(nil)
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
