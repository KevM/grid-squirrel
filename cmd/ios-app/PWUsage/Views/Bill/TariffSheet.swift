import PWUsageCore
import SwiftUI

struct TariffSheet: View {
    let site: MobileSite
    let actions: TariffTimelineActions
    /// Opened from Bill's setup card: start on the add-plan form.
    var startsAddingPlan = false
    /// Which plan to scroll to once the timeline loads.
    var scrollTarget: RatePlansScrollTarget?
    /// Set in Settings, where this screen is the Utility page.
    var billingCycle: UtilityBillingCycle?

    @Environment(\.scenePhase) private var scenePhase
    @State var model = TariffTimelineModel()
    var timeline: SiteTariffsTimelineResponse? { model.timeline }
    @State var route = TariffSheetRoute()
    private let historyOfferDismissals = RateEstimatesAccessoryDismissals.sharedHistoryOffer

    var body: some View {
        contentView
            .navigationTitle(title)
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
            .toolbar { toolbarContent }
            .task(id: site.id) { await model.open(load: actions.load, checkTesla: actions.refreshFromTesla) }
            .task(id: model.pollingKey(siteID: site.id, paused: route.activeModal != nil)) {
                await model.poll(paused: { route.activeModal != nil }, load: actions.load)
            }
            .task(id: scenePhase) { if scenePhase == .active { await model.tickMinutes() } }
            .onChange(of: timeline != nil, initial: true) { _, loaded in
                route.openIfNeeded(startsAddingPlan: startsAddingPlan, loaded: loaded)
            }
            .sheet(item: $route.activeModal, onDismiss: reloadTimeline) { modalView(for: $0) }
            .confirmationDialog(
                "Delete Rate Plan?",
                isPresented: isDeletingBinding,
                titleVisibility: .visible,
                presenting: route.pendingDeletion,
                actions: deleteDialogActions,
                message: deleteDialogMessage
            )
    }

    @ViewBuilder
    private var contentView: some View {
        if let timeline {
            timelineScrollView(timeline)
        } else if let loadError = model.loadError {
            belowBillingCycle(HomeRetryScreen(
                symbol: "exclamationmark.triangle", title: "Couldn't load rate plans",
                message: loadError, actionTitle: "Try Again"
            ) {
                await model.refresh(showSpinner: true, load: actions.load)
            })
        } else {
            belowBillingCycle(ProgressView("Loading rate plans..."))
        }
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Button {
                syncFromTesla()
            } label: {
                if model.isSyncing {
                    ProgressView().controlSize(.small)
                } else {
                    Label("Sync from Tesla", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            .disabled(model.isSyncing || model.isLoading)
        }
    }

    private func timelineScrollView(_ data: SiteTariffsTimelineResponse) -> some View {
        RatePlanScrollReader(target: scrollTarget?.periodID(in: data)) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    billingCycleSection
                    headerBannerSection(data)
                    timelinePeriodsSection(data)
                    TariffSheetFooterButtons(
                        onAddPlan: { route.activeModal = .editor(.add) },
                        onAiHandoff: { route.activeModal = .aiHandoff }
                    )
                }
                .padding(16)
                .frame(maxWidth: SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
            }
            .background { SectionTheme.bill.screenBackground }
            .homeRefreshable { await model.refresh(load: actions.load) }
        }
    }

    @ViewBuilder
    private func headerBannerSection(_ data: SiteTariffsTimelineResponse) -> some View {
        RateEstimatesRatePlanSection(
            estimates: data.estimates,
            historyStart: historyOfferStart(data),
            onFindHistory: { route.activeModal = .rateHistory },
            onDismissHistory: { historyOfferDismissals.dismiss(siteID: site.id) },
            onAddRatePlan: { route.activeModal = .newPlan(for: data) },
            addRatePlanTitle: RateEstimatesPresentation.addRatePlanTitle(for: data),
            onChooseUtility: {
                route.activeModal = .estimates(RateEstimatesPresentation.utilityRowPrompt(data.estimates))
            },
            onChoosePlan: { route.activeModal = .estimates(.pickPlan) }
        )
        if let actionError = model.actionError ?? model.refreshError {
            errorBanner(actionError)
        }
        if let reattribution = data.reattribution {
            ReattributionBannerView(
                status: reattribution,
                isRetrying: model.isRetryingReattribution,
                onRetry: retryReattribution
            )
        }
        if let syncNotice = model.syncNotice {
            Label(syncNotice, systemImage: "checkmark.circle.fill")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
        }
        if data.teslaSync.differsFromActiveManual {
            teslaDivergenceBanner(
                data.teslaSync, isSyncing: model.isSyncing, onCheck: syncFromTesla, onSend: openTeslaSync
            )
        }
        if model.offersTeslaSyncAfterApply, data.teslaSync.syncAvailable {
            teslaSyncPromptCard(onSend: openTeslaSync, onNotNow: { model.dismissSyncOffer() })
        }
        ActiveRatePlanCardView(timeline: data, now: model.minuteTick, onChangePlan: data.supportsRatePlanSelection
            ? { route.activeModal = .changePlan(for: data) } : nil)
    }

    @ViewBuilder
    private func timelinePeriodsSection(_ data: SiteTariffsTimelineResponse) -> some View {
        let rows = TariffTimelineRow.rows(in: data)
        if rows.isEmpty {
            CardContainer(padding: 18, cornerRadius: 16, spacing: 8) {
                Text("No rate plans yet")
                    .font(.headline)
                Text("Sync your plan from Tesla or create a custom Rate Plan.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        } else {
            Text("Rate Plan History")
                .font(.headline)
                .padding(.top, 4)
            ForEach(rows) { row in
                let period = row.details.period
                if let gap = row.gap { timelineGapRow(gap) }
                TariffPeriodCardView(
                    details: row.details,
                    currency: data.currency,
                    onEditPlan: { route.activeModal = .editor(.edit(period)) },
                    onCopyPlan: { route.activeModal = .editor(.copy(period)) },
                    onEditDates: { route.activeModal = .effectiveDates(period) },
                    onDelete: { route.pendingDeletion = period },
                    onRestoreTesla: row.canRestore
                        ? { route.activeModal = .restore(period) } : nil
                )
                .id(period.periodId)
                comparisonRows(for: row, in: data)
            }
        }
    }

    /// The history guide's first day while the offer shows: a guide the owner hasn't dismissed for this site.
    private func historyOfferStart(_ data: SiteTariffsTimelineResponse) -> String? {
        guard !historyOfferDismissals.isDismissed(siteID: site.id) else { return nil }
        return data.estimates?.historyGuide?.historyStart
    }

    /// Estimate and editor sheets can change the plans they show, so reload when one closes.
    private func reloadTimeline() {
        Task { await model.refresh(load: actions.load) }
    }

    private var isDeletingBinding: Binding<Bool> {
        Binding(
            get: { route.pendingDeletion != nil },
            set: { if !$0 { route.pendingDeletion = nil } }
        )
    }

    @ViewBuilder
    private func deleteDialogActions(for period: TariffPeriodDTO) -> some View {
        Button("Delete Rate Plan", role: .destructive) {
            route.pendingDeletion = nil
            Task { await model.delete(period, using: actions.deletePeriod) }
        }
        Button("Cancel", role: .cancel) {
            route.pendingDeletion = nil
        }
    }

    private func deleteDialogMessage(for period: TariffPeriodDTO) -> some View {
        Text(
            "Removing \"\(period.name)\" restores any prior Tesla or custom plan covering its dates "
                + "and recalculates historical costs."
        )
    }

    private func syncFromTesla() {
        Task { await model.checkTesla(actions.refreshFromTesla) }
    }

    private func retryReattribution() {
        Task { await model.retryReattribution(actions.retryReattribution) }
    }
}
