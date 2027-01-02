import PWUsageCore
import SwiftUI

struct BillView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    var layout: TabLayout = .compact
    var isSelected = true
    var onOpenSmartShift: (() -> Void)?
    @Environment(\.scenePhase) private var scenePhase
    @State private var projections = BillOutlookProjectionCache()
    @State private var amountBottom: CGFloat = 0
    @State private var visibleTop: CGFloat = 0
    @State private var sheet: BillSheet?
    private let scrollSpace = "billScrollContent"

    private var state: DashboardEndpointState<MobileBillResponse> { coordinator.bill }
    private var response: MobileBillResponse? { coordinator.bill.response }
    /// Nil until the rate plan timeline loads.
    private var hasRatePlans: Bool? { coordinator.savingsTimeline.map { !$0.periods.isEmpty } }
    private var timeZone: String { response?.site.timezone ?? "UTC" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if state.isUnavailable {
                    AvailabilityBanner(
                        message: "The estimate could not be refreshed. "
                            + "Any amount shown keeps its original calculation time.",
                        symbol: "clock.badge.exclamationmark"
                    )
                }
                if let response {
                    TimelineView(.periodic(from: .now, by: 60)) { _ in
                        outlook(response, now: .now)
                    }
                } else if state.isUnavailable {
                    EmptyCard(
                        symbol: "doc.text.magnifyingglass", title: "Bill estimate unavailable",
                        message: "The server could not provide a current estimate. "
                            + "Try again when your connection is available."
                    )
                } else {
                    HStack(spacing: 12) {
                        ProgressView()
                        Text("Loading bill estimate")
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(22)
                    .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
                }
            }
            .padding(20)
            .coordinateSpace(name: scrollSpace)
            .frame(maxWidth: layout == .wide ? layout.dashboardWidth : SectionTheme.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, top in
            visibleTop = top
        }
        .homeRefreshable {
            Task { await coordinator.refreshSavings() }
            async let refreshAnalysis: Void = coordinator.solarAnalysis.refresh()
            await coordinator.billOutlookRefreshed()
            await refreshAnalysis
        }
        .task(id: "\(site.id)-\(isSelected)") {
            if isSelected {
                Task { await coordinator.refreshSavings() }
                await coordinator.billOutlookAppeared()
            } else {
                coordinator.solar.disappeared(.bill)
            }
        }
        .task(id: "\(site.id)-\(isSelected)-\(scenePhase)") {
            if isSelected, scenePhase == .active { await coordinator.solarAnalysis.keepCurrent() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && isSelected {
                Task { await coordinator.refreshSavings() }
                Task { await coordinator.billOutlookAppeared(markVisible: false) }
            }
        }
        .onDisappear { coordinator.solar.disappeared(.bill) }
        .background { SectionTheme.bill.screenBackground }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .savings(move, currency):
                BillSavingsSheet(move: move, currency: currency, onOpenSmartShift: onOpenSmartShift)
            case let .details(details):
                BillEstimateDetailsSheet(details: details)
            case let .ratePlans(startsAdding, scrollTarget):
                RatePlansSheet(
                    site: site, actions: .live(coordinator), startsAddingPlan: startsAdding, scrollTarget: scrollTarget
                )
            }
        }
        .navigationTitle("Current Bill")
        .inlineNavigationTitle()
        .toolbar {
            if let bill = response?.currentBill, amountBottom > 0, visibleTop >= amountBottom {
                if #available(iOS 26, *) {
                    ToolbarItem(placement: .topBarTrailing) {
                        toolbarAmount(bill)
                    }
                    .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        toolbarAmount(bill)
                    }
                }
            }
        }
    }

    private func toolbarAmount(_ bill: MobileBillResponse.Bill) -> some View {
        let amount = DashboardPresentation.currency(bill.estimatedCost, code: bill.currency)
        return Text(amount)
            .font(.subheadline.weight(.semibold))
            .monospacedDigit()
            .accessibilityLabel("Current bill estimate, \(amount)")
    }

    @ViewBuilder private func outlook(_ response: MobileBillResponse, now: Date) -> some View {
        let context = coordinator.solar.loadPlanningContext ?? coordinator.solar.householdPattern
        let forecast = coordinator.solar.pricingForecastIntervals(at: now)
        let bill = response.currentBill
        let screen = BillOutlookScreen(
            history: response.outlook, context: context, forecast: forecast, now: now,
            cycleEnd: bill.cycleEnd, soFar: bill.estimatedCost, timeZone: timeZone,
            unavailable: state.isUnavailable, waiting: coordinator.billProjectionIsPending(at: now),
            cache: projections)
        let header = estimateHeader(response, screen: screen)
        let supporting = supportingCards(response, move: screen.savingsMove)
        let chart = outlookChart(response, screen: screen, now: now)
        if layout == .wide {
            HStack(alignment: .top, spacing: 22) {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    chart
                }
                .frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: 16) {
                    supporting
                    if screen.chartHistory != nil, !bill.periods.isEmpty {
                        BillRatePeriodTotals(periods: bill.periods, currency: bill.currency)
                    }
                    billMetadata(response, usesSolar: screen.result.usesSolar)
                }
                .frame(width: 420)
            }
        } else {
            header
            supporting
            chart
        }
    }

    @ViewBuilder private func supportingCards(_ response: MobileBillResponse, move: BillSavingsMove?) -> some View {
        let bill = response.currentBill
        if let move {
            BillSavingsRow(move: move, currency: bill.currency) {
                sheet = .savings(move, currency: bill.currency)
            }
        }
        if let prompt = RateEstimatesPresentation.prompt(coordinator.savingsTimeline?.estimates) {
            RateEstimatesSetupCard(
                prompt: prompt,
                utilityName: coordinator.savingsTimeline?.estimates?.utilityName,
                onChoose: { coordinator.presentedSheet = .rateEstimates(prompt) },
                onAddRatePlan: prompt != .pickPlan ? { sheet = .ratePlans(startsAdding: true, scrollTo: nil) } : nil
            )
        }
        if let evForecast = coordinator.evCalendar.forecast.live, evForecast.billSummary.hasPlannedCharges {
            plannedEvCard(evForecast)
        }
        savingsCard(bill)
    }

    @ViewBuilder
    private func outlookChart(_ response: MobileBillResponse, screen: BillOutlookScreen, now: Date) -> some View {
        let bill = response.currentBill
        if let history = screen.chartHistory {
            BillOutlookChart(history: history, projected: screen.result.points, cycleStart: bill.cycleStart,
                             cycleEnd: bill.cycleEnd, now: now, timeZone: timeZone,
                             currency: bill.currency,
                             totals: bill.periods, isWide: layout == .wide)
            if screen.showsForecastUnavailable {
                Text("Forecast unavailable. Showing recorded energy with its original calculation time.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        } else {
            BillRatePeriodTotals(periods: bill.periods, currency: bill.currency)
        }
        if layout != .wide { billMetadata(response, usesSolar: screen.result.usesSolar) }
    }

    func plannedEvCard(_ forecast: EvCalendarForecast) -> BillPlannedEvCard {
        BillPlannedEvCard(
            summary: forecast.billSummary,
            vehicles: forecast.vehicles,
            onOpenSmartShift: onOpenSmartShift.map { open in
                { jobID in
                    coordinator.focusedEvVehicleJobID = jobID
                    open()
                }
            }
        )
    }

    private func savingsCard(_ bill: MobileBillResponse.Bill) -> some View {
        let snapshot = coordinator.solarAnalysis.snapshot
        return BillSavingsCard(
            state: coordinator.presentedSavings(forCycle: SavingsCycle(start: bill.cycleStart, end: bill.cycleEnd)),
            currency: snapshot?.currency ?? bill.currency,
            hasRatePlans: hasRatePlans,
            onOpenRatePlans: {
                let entry = SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans)
                sheet = .ratePlans(startsAdding: entry.startsAdding, scrollTo: entry.startsAdding ? nil : .today)
            },
            onCaveatAction: routeCaveat
        )
    }

    private func routeCaveat(_ action: SavingsCaveat.Action) {
        switch action {
        case let .openRatePlans(ranges):
            sheet = .ratePlans(startsAdding: false, scrollTo: .firstUncovered(within: ranges))
        case .fixRatePlans:
            sheet = .ratePlans(startsAdding: false, scrollTo: nil)
        }
    }

    private func estimateHeader(_ response: MobileBillResponse, screen: BillOutlookScreen) -> some View {
        let bill = response.currentBill
        return BillEstimateHeader(
            soFar: bill.estimatedCost, currency: bill.currency, projection: screen.projection,
            fillFraction: screen.fillFraction, daysLeft: screen.daysLeft, isSelected: isSelected,
            onInfo: {
                sheet = .details(.init(basis: screen.basis, periods: bill.periods, currency: bill.currency))
            },
            scrollSpace: scrollSpace,
            onAmountBottomChange: { amountBottom = $0 }
        )
    }

    private func billMetadata(_ response: MobileBillResponse, usesSolar: Bool) -> some View {
        let cycleStart = DashboardPresentation.date(response.currentBill.cycleStart,
                                                    timeZoneIdentifier: timeZone, dateStyle: .short)
        let cycleEnd = DashboardPresentation.date(response.currentBill.cycleEnd,
                                                  timeZoneIdentifier: timeZone, dateStyle: .short)
        return VStack(alignment: .leading, spacing: 3) {
            Text("Estimates cover energy charges and credits.")
            Text("\(site.name) · Billing cycle \(cycleStart)–\(cycleEnd)")
            if let energyDataThrough = response.sources.energyDataThrough {
                let through = DashboardPresentation.date(energyDataThrough, timeZoneIdentifier: timeZone,
                                                         dateStyle: .short, timeStyle: .short)
                Text("Energy through \(through)")
            }
            if let source = coordinator.solar.attributionDescriptor(usesSolar: usesSolar) {
                SolarForecastAttributionView(descriptor: source)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private enum BillSheet: Identifiable {
    case savings(BillSavingsMove, currency: String)
    case details(BillEstimateDetails)
    case ratePlans(startsAdding: Bool, scrollTo: RatePlansScrollTarget?)

    var id: String {
        switch self {
        case .savings: "savings"
        case .details: "details"
        case .ratePlans: "ratePlans"
        }
    }
}
