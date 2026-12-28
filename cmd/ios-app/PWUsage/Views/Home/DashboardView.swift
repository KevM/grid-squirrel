import PWUsageCore
import SwiftUI

/// The Home tab's content. It has no navigation chrome of its own: the host
/// supplies the stack (which shows `navigationTitle`), and the summary cards
/// switch tabs through `onOpenTab` rather than pushing duplicate pages.
struct DashboardView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    let onOpenTab: (AppTab) -> Void
    var onRefresh: (() async -> Void)?

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    var layout: TabLayout = .compact
    /// Re-checks the stale notice each minute; readings age without the view otherwise redrawing.
    @State private var clock = Date.now
    /// False once the Live card scrolls away, which adds the scoreboard under the bar's title.
    @State private var liveCardIsVisible = true
    /// Last measured Live card frame and scroll edge. A class box, so scrolling
    /// updates them without redrawing; only the visibility flip redraws.
    @State private var liveCardTracking = LiveCardTracking()
    nonisolated static let scrollContentSpace = "homeScrollContent"

    var today: SiteTodayState? { coordinator.today.response }
    var todaySummary: TodayEnergySummary? { coordinator.todaySummary }
    var power: MobileLivePowerResponse? { coordinator.power.response }
    var bill: MobileBillResponse? { coordinator.bill.response }

    var body: some View {
        let week = weekSolarOutlook(tick: clock)
        return ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                staleNotice
                if let key = site.homeAdminNoticeKey {
                    HomeAdminNotice(siteName: site.name, key: key).id(key)
                }
                if layout == .wide {
                    Grid(alignment: .topLeading, horizontalSpacing: 22) {
                        GridRow {
                            liveSection.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            todaySection.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            VStack(spacing: 18) {
                                billNavigation
                                loadTimingNavigation
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    .environment(\.dashboardCardsFillHeight, true)
                    if showsConnectionCard || summaryPhase(at: .now) == .loaded,
                       todaySummary?.energyDataThrough != nil {
                        homeChart(expanded: true)
                    }
                    if let week { weekSolarSection(week) }
                } else if layout == .regular {
                    Grid(alignment: .topLeading, horizontalSpacing: 22, verticalSpacing: 22) {
                        GridRow {
                            liveSection.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            todaySection.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        }
                        if let week {
                            GridRow {
                                weekSolarSection(week).frame(maxWidth: .infinity, alignment: .topLeading)
                                    .gridCellColumns(2)
                            }
                        }
                        GridRow {
                            billNavigation.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            loadTimingNavigation.frame(maxWidth: .infinity, maxHeight: .infinity,
                                                       alignment: .topLeading)
                        }
                    }
                    // Side-by-side cards share a top and bottom edge.
                    .environment(\.dashboardCardsFillHeight, true)
                } else {
                    liveSection
                    todaySection
                    if let week { weekSolarSection(week) }
                    billNavigation
                    loadTimingNavigation
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 14)
            .padding(.bottom, 28)
            .frame(maxWidth: layout.dashboardWidth)
            .frame(maxWidth: .infinity)
            .coordinateSpace(name: Self.scrollContentSpace)
        }
        // Measured against the edge below the bar: visibility APIs count content
        // under the translucent bar as on screen, so the card would seem visible too long.
        .onScrollGeometryChange(for: Double.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, visibleTop in
            liveCardTracking.visibleTop = visibleTop
            updateLiveCardVisibility()
        }
        .refreshable {
            if let onRefresh {
                await onRefresh()
            } else {
                await coordinator.refreshAll(trigger: .userGesture)
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                clock = .now
            }
        }
        .background(SectionTheme.groupedBackground)
        .navigationTitle(site.name)
        .inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .principal) {
                // Ticks like the Live card so stale readings drop back to the name.
                TimelineView(.periodic(from: .now, by: 60)) { _ in
                    HomeLiveTitle(
                        siteName: site.name,
                        scoreboard: liveCardIsVisible ? nil : liveScoreboard(now: .now)
                    )
                }
            }
        }
    }

    /// Re-run on scroll and when the card moves without one (banner, layout or loading change).
    func liveCardFrameChanged(_ frame: CGRect) {
        liveCardTracking.cardFrame = frame
        updateLiveCardVisibility()
    }

    private func updateLiveCardVisibility() {
        let isVisible = DashboardPresentation.liveCardIsVisible(
            cardMinY: liveCardTracking.cardFrame.minY, cardMaxY: liveCardTracking.cardFrame.maxY,
            visibleTop: liveCardTracking.visibleTop
        )
        if isVisible != liveCardIsVisible { liveCardIsVisible = isVisible }
    }

    /// Waits for the raise/site-switch refresh to finish, so it appears only
    /// when a refresh could not bring Home current, never over cache about to update.
    @ViewBuilder private var staleNotice: some View {
        // Reads `clock` only to redraw each minute: it pauses in the background, so
        // after a raise it lags, and fresh readings would look like future ones.
        if coordinator.refreshSettled, !showsConnectionCard, let message = refreshNoticeMessage {
            AvailabilityBanner(message: message, symbol: "clock.badge.exclamationmark")
        }
    }

    private var historyRefreshStatus: MobileHistoryRefreshStatus? {
        coordinator.todayHistoryRefreshStatus
    }

    private var refreshNoticeMessage: String? {
        if let message = historyOutcomeMessage {
            return message
        }
        if DashboardPresentation.homeNeedsRefresh(
            readingTimes, energySources: energyReadingTimes, awaitingEnergy: historyRefreshStatus == .awaitingData,
            now: max(clock, .now)
        ) {
            return "Some readings are over an hour old or unavailable. Pull down to refresh."
        }
        return nil
    }

    private var readingTimes: [Date?] {
        var dates: [Date?] = []
        if let power {
            dates.append(power.sources.liveStatusAt)
            dates.append(power.sources.stateOfChargeAt)
        } else if coordinator.livePowerIsUnavailable {
            dates.append(nil)
        }
        if today == nil, coordinator.today.isUnavailable { dates.append(nil) }
        if bill == nil, coordinator.bill.isUnavailable { dates.append(nil) }
        return dates
    }

    private var energyReadingTimes: [Date?] {
        var dates: [Date?] = []
        if today != nil {
            let todayThrough = todaySummary?.energyDataThrough
            dates.append(todayThrough)
            if let timing = coordinator.loadTimingProjection(at: max(clock, .now)).activeLoadTiming {
                dates.append(timing.energyDataThrough ?? todayThrough)
            }
        }
        if let bill { dates.append(bill.sources.energyDataThrough) }
        return dates
    }

    private var historyOutcomeMessage: String? {
        DashboardPresentation.historyRefreshMessage(
            historyRefreshStatus, isUnavailable: coordinator.today.isUnavailable,
            energySources: energyReadingTimes, now: max(clock, .now)
        )
    }

    private var missingEnergyMessage: String {
        historyOutcomeMessage ?? "Today’s totals will appear after the first energy sample is recorded."
    }

    var showsConnectionCard: Bool { coordinator.sessionVerified && coordinator.livePowerNeedsConnection }

    @ViewBuilder private var todaySection: some View {
        if showsConnectionCard {
            if let today, let through = todaySummary?.energyDataThrough {
                energySection(title: DashboardPresentation.savedEnergyHeading(
                    day: today.localDate, through: through, now: max(clock, .now), timeZone: today.timeZone
                ))
            }
        } else {
            energySection(title: coordinator.today.isRestored || !coordinator.sessionVerified
                ? "Energy · \(today?.localDate ?? "Last visit")" : "Today so far")
        }
    }

    private func energySection(title: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeading(title)
            Group {
                if showsConnectionCard || summaryPhase(at: .now) == .loaded, today != nil {
                    todayContent
                } else {
                    HomeWaitingCard(card: .today, phase: summaryPhase(at:)) { todayPlaceholder }
                }
            }
            .transition(cardTransition)
        }
        .animation(cardAnimation, value: summaryPhase(at: .now) == .loaded)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.today")
    }

    @ViewBuilder private var todayContent: some View {
        if let summary = todaySummary, let through = summary.energyDataThrough {
            StatusCard {
                if layout == .wide {
                    wideTotals(todayTiles(for: summary), through: through)
                } else {
                    adaptiveGrid(todayTiles(for: summary))
                    homeChart(expanded: false)
                }
            }
        } else {
            EmptyCard(symbol: "chart.bar", title: "No energy data yet", message: missingEnergyMessage)
        }
    }

    private func todayTiles(for summary: TodayEnergySummary) -> [MetricTile] {
        let tiles = TodayEnergyPresentation.tiles(
            homeKwh: summary.homeKwh, solarKwh: summary.solarKwh,
            gridNetKwh: summary.gridNetKwh, batteryNetKwh: summary.batteryNetKwh
        )
        guard !coordinator.today.isRestored, let day = coordinator.todayFlowDay else { return tiles }
        let sparklines = PowerSparklines.daySoFar(
            day: day,
            solarForecast: coordinator.solarForecastPublication?.intervals ?? []
        )
        return TodayEnergyPresentation.applying(sparklines, to: tiles)
    }

    private var billNavigation: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeading("Current Bill")
            Group {
                if billPhase(at: .now) == .loaded, let bill {
                    billButton(bill)
                } else {
                    HomeWaitingCard(card: .bill, phase: billPhase(at:), theme: .bill) { billPlaceholder }
                }
            }
            .transition(cardTransition)
        }
        .animation(cardAnimation, value: billPhase(at: .now) == .loaded)
    }

    private func billButton(_ bill: MobileBillResponse) -> some View {
        let cycleStart = DashboardPresentation.date(bill.currentBill.cycleStart, timeZoneIdentifier: siteTimeZone)
        let cycleEnd = DashboardPresentation.date(bill.currentBill.cycleEnd, timeZoneIdentifier: siteTimeZone)
        return Button { onOpenTab(.bill) } label: {
            StatusCard(theme: .bill, fillAlignment: .leading) {
                billCardContent(
                    cost: DashboardPresentation.currency(bill.currentBill.estimatedCost,
                                                         code: bill.currentBill.currency),
                    cycle: "\(cycleStart) – \(cycleEnd)"
                )
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint("Opens the Bill tab")
            .accessibilityIdentifier("home.bill")
        }
        .buttonStyle(.plain)
        .pointerHoverEffect()
    }

    private var loadTimingNavigation: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeading("Smart Shift")
            Group {
                if smartShiftPhase(at: .now) == .loaded {
                    smartShiftButton
                } else {
                    HomeWaitingCard(card: .smartShift, phase: smartShiftPhase(at:), theme: .loadTiming) {
                        smartShiftPlaceholder
                    }
                }
            }
            .transition(cardTransition)
        }
        .animation(cardAnimation, value: smartShiftPhase(at: .now) == .loaded)
    }

    private var smartShiftButton: some View {
        let projection = coordinator.loadTimingProjection(at: max(clock, .now))
        let summary = DashboardPresentation.loadTimingSummary(
            projection.activeLoadTiming,
            hasTariff: DashboardPresentation.hasActiveTariff(label: projection.activeTariff),
            currencyCode: coordinator.siteCurrency
        )
        let detail = layout == .wide ? smartShiftDetail : nil
        return Button { onOpenTab(.smartShift) } label: {
            StatusCard(theme: .loadTiming, fillAlignment: .leading) {
                smartShiftCardContent(summary)
                if let detail {
                    Text(detail).font(.footnote).foregroundStyle(.secondary).padding(.top, 8)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([summary.accessibilityLabel, detail].compactMap(\.self).joined(separator: ". "))
            .accessibilityHint("Opens Smart Shift")
        }
        .buttonStyle(.plain)
        .pointerHoverEffect()
    }

    var siteTimeZone: String { coordinator.siteTimeZoneIdentifier }

    func adaptiveGrid(_ tiles: [MetricTile]) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            AnyView(VStack(spacing: 10) {
                ForEach(tiles.indices, id: \.self) { tiles[$0] }
            })
        } else {
            AnyView(LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                              spacing: 10) {
                    ForEach(tiles.indices, id: \.self) { tiles[$0] }
                })
        }
    }

    func sectionHeading(_ title: String) -> some View {
        Text(title)
            .font(.title3.weight(.bold))
            .accessibilityAddTraits(.isHeader)
    }
}

extension EnvironmentValues {
    /// Set by the two-column layout so cards stretch to the tallest card in their row.
    @Entry var dashboardCardsFillHeight = false
}

// All four cards keep their identity as the layout changes their column and row.
// This animates role changes without repeated energy-flow animation or duplicate views.

/// Scroll-driven measurements kept out of SwiftUI's change tracking.
final class LiveCardTracking {
    var cardFrame: CGRect = .zero
    var visibleTop: Double = 0
}
