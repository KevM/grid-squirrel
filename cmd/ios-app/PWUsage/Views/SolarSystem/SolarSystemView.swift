import PWUsageCore
import SwiftUI

/// Solar System in Settings: finding the site's solar system as a picture, which then becomes the
/// System card with what was found, and the home location it was found from. Merges the former
/// Site History and Solar Forecast.
struct SolarSystemView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    /// Nil when the site has no history available; the screen then shows only what is stored.
    let site: MobileSite
    let status: SiteHistoryStatus?
    var debugActions: SiteHistoryDebugActions?
    var launch: SolarSystemLaunch?
    /// After a new home location is saved, so a search that stopped for want of one resumes.
    var onLocationSaved: () -> Void = {}
    /// The reveal owed for a system found while nobody was watching has been seen.
    var onRevealSeen: () -> Void = {}
    /// The screen appeared (`true`) or went away (`false`), so onboarding progress is watched.
    var onWatchingChanged: (Bool) -> Void = { _ in }
    /// The server's full-history access and its opt-in; nil hides the row.
    var fullHistory: FullHistoryModel?
    /// On-device health classification for demo fixtures.
    var solarHealth: SolarHealthModel?

    private static let visualID = "solar-system-visual"

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.reconnectTesla) private var reconnectTesla
    @State private var session = SolarSystemSession()
    @State private var destination: SolarSystemSheet?
    @State private var outcome: SolarLocationShareResult?

    private var scope: SolarSystemSession.Scope {
        .init(siteID: site.id, generation: coordinator.siteGeneration)
    }

    private var record: SolarLayoutRecord? { session.scope == scope ? session.record : nil }

    private var stored: (location: SolarHomeLocation?, layout: SolarLayout?)? {
        guard case .enabled(let location, let layout, _)? = coordinator.solar.layoutStatus else { return nil }
        return (location, layout)
    }

    var body: some View {
        // Waiting text names a time, so re-read the clock now and then.
        TimelineView(.periodic(from: .now, by: 60)) { context in
            content(SiteHistoryPresentation(status: status, now: context.date))
        }
        .navigationTitle("Solar System")
        .inlineNavigationTitle()
        .onAppear { onWatchingChanged(true) }
        .onDisappear { onWatchingChanged(false) }
        .sheet(item: $destination) { sheet in
            sheetContent(sheet)
        }
        .onChange(of: scope) {
            destination = nil
            outcome = nil
        }
        .onAppear {
            solarHealth?.markFindingsSeen()
            coordinator.solarAnalysis.markFindingsSeen()
            if launch?.takeLocation() == true { destination = .location }
        }
        .task { await solarHealth?.reloadIfNeeded() }
        .task(id: "\(site.id)-\(scenePhase)") {
            if scenePhase == .active { await coordinator.solarAnalysis.keepCurrent() }
        }
        .onChange(of: healthReport) { coordinator.solarAnalysis.markFindingsSeen() }
        .onChange(of: solarHealth?.hasUnreadFinding) { solarHealth?.markFindingsSeen() }
        .onDisappear { coordinator.solar.disappeared(.settings) }
        .task(id: scope) {
            await session.load(
                scope: scope,
                read: { await coordinator.manualLayoutRecord() },
                refresh: { await coordinator.solarSettingsAppeared() })
            guard !Task.isCancelled else { return }
            await coordinator.loadTimingDetailAppeared(surface: nil)
        }
        .task(id: site.id) { await coordinator.refreshSavings() }
    }

    @ViewBuilder private func sheetContent(_ sheet: SolarSystemSheet) -> some View {
        switch sheet {
        case .location:
            HomeLocationSheet(coordinator: coordinator) { result in
                outcome = result
                onLocationSaved()
            }
        case .panels(let origin):
            ManualLayoutEditor(initial: record?.manualLayout, detected: record?.result) { layout in
                await session.save(
                    scope: origin,
                    isCurrent: { isCurrent(origin) },
                    write: { await coordinator.saveManualLayout(layout) },
                    read: { await coordinator.manualLayoutRecord() },
                    refreshAnalysis: {
                        solarHealth?.reload()
                        await coordinator.solarAnalysis.refresh()
                    })
            }
        case .findings:
            if let report = healthReport {
                SolarHealthFindingsSheet(report: report, context: inspectionContext(layout: activeLayout))
            }
        case .systemCosts(let origin):
            SystemCostsForm(
                costs: coordinator.savingsTimeline?.systemCosts,
                batteryStartDay: batteryStartDay,
                hasPowerwall: hasPowerwall,
                timeZone: siteTimeZone,
                currency: currency
            ) { request in
                guard isCurrent(origin) else { return "The selected home changed." }
                return await coordinator.saveSystemCosts(request)
            }
        case let .ratePlans(startsAdding, scrollTarget):
            RatePlansSheet(
                site: site, actions: .live(coordinator), startsAddingPlan: startsAdding, scrollTarget: scrollTarget)
        case .rateEstimates(let prompt):
            RateEstimatesSetupSheet(
                prompt: prompt, utilityName: coordinator.savingsTimeline?.estimates?.utilityName,
                actions: .live(coordinator))
        }
    }

    private func isCurrent(_ origin: SolarSystemSession.Scope) -> Bool {
        origin == scope && coordinator.selectedSiteID == origin.siteID
    }

    /// The savings timeline's zone first, so the payback section matches the savings math; then the bill's zone.
    private var siteTimeZone: TimeZone {
        let identifier = coordinator.savingsTimeline?.timezone ?? coordinator.bill.response?.site.timezone ?? ""
        return TimeZone(identifier: identifier) ?? .current
    }

    private var currency: String {
        analysisSnapshot?.currency ?? coordinator.savingsTimeline?.currency
            ?? coordinator.bill.response?.currentBill.currency ?? "USD"
    }

    /// The Powerwall's first day of battery flow, from the savings report.
    private var batteryStartDay: String? {
        if coordinator.solarAnalysis.usesServer { return analysisSnapshot?.savings?.batteryStartDay }
        guard case .ready(let report) = coordinator.savings else { return nil }
        return report.batteryStartDay
    }

    private var hasPowerwall: Bool {
        coordinator.savingsTimeline?.battery != nil
            || batteryStartDay != nil
            || coordinator.savingsTimeline?.systemCosts?.powerwall != nil
    }

    private var activeLayout: SolarLayout? {
        status != nil ? status?.layout : stored?.layout
    }

    private func content(_ presentation: SiteHistoryPresentation) -> some View {
        // The status's own layout honors the Debug "Ignore Existing Layout" setting.
        let layout = activeLayout
        return ScrollViewReader { proxy in
            list(presentation, layout: layout)
                // The screen keeps its place between visits, and an owed reveal plays only once.
                .onAppear {
                    scrollToRevealIfOwed(proxy)
                    focusFullHistoryIfAsked(proxy)
                }
                .onChange(of: fullHistory?.access != nil) { focusFullHistoryIfAsked(proxy) }
                .onChange(of: status?.isRevealOwed) { withAnimation { scrollToRevealIfOwed(proxy) } }
        }
    }

    private func scrollToRevealIfOwed(_ proxy: ScrollViewProxy) {
        guard status?.isRevealOwed == true else { return }
        proxy.scrollTo(Self.visualID, anchor: .top)
    }

    private func list(_ presentation: SiteHistoryPresentation, layout: SolarLayout?) -> some View {
        let overlay = houseHealthOverlay
        return List {
            if status != nil || layout != nil {
                Section {
                    SolarSystemVisual(
                        input: SolarSystemSceneInput(
                            status: status, layout: layout, isWaiting: presentation.phase == .waiting,
                            manualLayout: record?.manualLayout, healthOverlay: overlay, now: .now),
                        summary: status == nil && layout != nil
                            ? layout.map(SiteHistoryPresentation.describe) ?? "" : presentation.accessibilitySummary,
                        onRevealSeen: onRevealSeen)
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 12, trailing: 0))
                        .id(Self.visualID)
                    if status != nil, !presentation.statusLine.isEmpty { statusRow(presentation) }
                    if let layout {
                        SolarSystemDetailsRows(
                            layout: layout, manual: record?.manualLayout,
                            isImproving: presentation.phase == .foundImproving)
                    }
                } header: {
                    systemHeader(hasLayout: layout != nil)
                }
            } else if coordinator.solar.layoutStatus == nil {
                Section { Text("Checking solar forecast availability…") }
            } else if stored == nil {
                Section { Text("Solar forecasting isn’t available for this site yet.") }
            }
            fullHistorySection
            savingsSection
            paybackSection
            panelHealthSection(
                onShowFindings: { destination = .findings },
                onEditLayout: { destination = .panels(scope) }
            )
            if stored != nil || status != nil { locationSection }
            #if DEBUG
                if let debugActions { SiteHistoryDebugSection(actions: debugActions) }
            #endif
        }
    }

    /// Nil until the rate plan timeline loads.
    private var hasRatePlans: Bool? { coordinator.savingsTimeline.map { !$0.periods.isEmpty } }

    private var savingsSection: some View {
        SolarSystemSavingsSection(
            state: coordinator.presentedSavings(),
            currency: currency,
            hasRatePlans: hasRatePlans,
            onOpenRatePlans: {
                let entry = SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans)
                destination = .ratePlans(startsAdding: entry.startsAdding, scrollTo: entry.startsAdding ? nil : .today)
            },
            onCaveatAction: routeCaveat,
            estimatePrompt: RateEstimatesPresentation.prompt(coordinator.savingsTimeline?.estimates),
            estimateUtilityName: coordinator.savingsTimeline?.estimates?.utilityName,
            onChooseEstimateSetup: { destination = .rateEstimates($0) },
            fixedPlanNote: RateEstimatesPresentation.fixedPlanMayBeOutdatedNote(
                coordinator.savingsTimeline?.estimates,
                referencePeriods: coordinator.savingsTimeline?.referencePeriods ?? [],
                periods: coordinator.savingsTimeline?.periods ?? []
            ),
            historyCoverage: historyCoverage,
            timeZone: siteTimeZone,
            computedAt: analysisSnapshot?.computedAt,
            onHistoryAction: runHistoryAction
        )
    }

    private var historyCoverage: SavingsHistoryCoverage {
        if let snapshot = analysisSnapshot { return SavingsHistoryCoverage(snapshot: snapshot) }
        guard case .ready(let report) = coordinator.savings else { return .complete }
        return SavingsHistoryCoverage(firstStoredDay: report.firstStoredDay, fullHistory: fullHistory?.access)
    }

    func runHistoryAction(_ action: FullHistoryPresentation.Action) {
        switch action {
        case .load: Task { await fullHistory?.optIn() }
        case .reconnectTesla: Task { await reconnectTesla?.perform() }
        case .addRatePlan: destination = .ratePlans(startsAdding: true, scrollTo: nil)
        }
    }

    private func routeCaveat(_ action: SavingsCaveat.Action) {
        switch action {
        case let .openRatePlans(ranges):
            destination = .ratePlans(startsAdding: false, scrollTo: .firstUncovered(within: ranges))
        case .fixRatePlans: destination = .ratePlans(startsAdding: false, scrollTo: nil)
        }
    }

    private var paybackSection: some View {
        SolarSystemPaybackSection(
            state: coordinator.presentedSavings(),
            costs: coordinator.savingsTimeline?.systemCosts,
            change: solarHealth?.report?.changeOverTime,
            currency: currency,
            timeZone: siteTimeZone,
            onEditCosts: { destination = .systemCosts(scope) },
            onCaveatAction: routeCaveat,
            historyCoverage: historyCoverage,
            computedAt: analysisSnapshot?.computedAt,
            onHistoryAction: runHistoryAction
        )
    }

    var analysisSnapshot: SolarAnalysisSnapshot? { coordinator.solarAnalysis.snapshot }

    var healthReport: SolarHealthReport? {
        analysisSnapshot?.solarHealth?.report ?? solarHealth?.report
    }

    var healthInspection: SolarHealthInspection? {
        analysisSnapshot?.solarHealth?.inspection ?? solarHealth?.result.map { SolarHealthInspection($0) }
    }

    /// The card's title, with Edit at the top right once a system is found, as Smart Shift's cards do.
    private func systemHeader(hasLayout: Bool) -> some View {
        HStack {
            Text(hasLayout ? "System" : "Find Your Solar System")
            Spacer()
            if hasLayout {
                Button("Edit") { destination = .panels(scope) }
                    .textCase(nil)
                    .font(.subheadline.weight(.medium))
            }
        }
    }

    private func statusRow(_ presentation: SiteHistoryPresentation) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(presentation.statusLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            if let action = presentation.action { actionButton(action) }
        }
    }

    @ViewBuilder private func actionButton(_ action: SiteHistoryPresentation.Action) -> some View {
        switch action {
        case .reconnectTesla:
            if let reconnectTesla {
                Button("Reconnect Tesla") { Task { await reconnectTesla.perform() } }
                    .emphasisProminentButton()
            }
        case .addLocation:
            Button("Add Location") { destination = .location }
                .emphasisProminentButton()
        case .useExactLocation:
            Button("Set Home Location") { destination = .location }
        }
    }

    // MARK: - Home location

    private var location: SolarHomeLocation? { stored?.location }

    private func inspectionContext(layout: SolarLayout?) -> SolarHouseInspectionContext {
        SolarHouseInspectionContext(
            layout: layout,
            manualLayout: record?.manualLayout,
            result: healthInspection,
            latitude: location?.latitude ?? status?.latitude ?? 40.0,
            longitude: location?.longitude ?? 0.0)
    }

    private var houseHealthOverlay: SolarHouseHealthOverlay? {
        guard healthReport != nil || healthInspection != nil else { return nil }
        let latitude = location?.latitude ?? status?.latitude ?? 40.0
        return SolarHouseHealthOverlay(
            report: healthReport,
            result: healthInspection,
            state: SolarHouseHealthState(latitude: latitude),
            latitude: latitude,
            longitude: location?.longitude ?? 0.0)
    }

    private var locationSection: some View {
        Section {
            LabeledContent("Home location", value: locationValue)
            if let outcome { SolarLocationOutcomeView(outcome: outcome) }
            Button(locationButtonTitle) { destination = .location }
        } header: {
            Text("Home Location")
        } footer: {
            Text("We use this location for panel direction, solar forecasts and optional EV trip planning. "
                + "Everyone with access to your home sees the location rounded to about 1 km.")
        }
    }

    /// The coordinator's record when it has one, else the status's (read from the same record).
    private var locationState: SiteHistoryStatus.LocationState {
        if let source = location?.source { return source.isExact ? .exact : .estimated }
        return status?.location ?? .none
    }

    private var locationValue: String {
        switch locationState {
        case .none: "Not set"
        case .estimated: "Estimated"
        case .exact: "Provided"
        }
    }

    /// A location action is always available, so a declined or failed attempt can be retried.
    private var locationButtonTitle: String {
        switch locationState {
        case .none: "Add Location"
        case .estimated: "Set Home Location"
        case .exact: "Update Home Location"
        }
    }
}
