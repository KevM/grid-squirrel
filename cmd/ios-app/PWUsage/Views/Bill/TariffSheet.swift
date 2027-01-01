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
    @State private var actionError: String?
    @State private var isSyncing = false
    @State private var syncNotice: String?
    @State var offersTeslaSyncAfterApply = false
    @State private var isRetryingReattribution = false
    @State var activeModal: TariffSheetModal?
    @State private var pendingDeletion: TariffPeriodDTO?
    @State private var didOpenStartingAddForm = false
    private let historyOfferDismissals = RateEstimatesAccessoryDismissals.sharedHistoryOffer

    var body: some View {
        contentView
            .navigationTitle(title)
        #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
        #endif
            .toolbar { toolbarContent }
            .task(id: site.id) { await model.open(load: actions.load, checkTesla: actions.refreshFromTesla) }
            .task(id: model.pollingKey(siteID: site.id, paused: activeModal != nil)) {
                await model.poll(paused: { activeModal != nil }, load: actions.load)
            }
            .task(id: scenePhase) { if scenePhase == .active { await model.tickMinutes() } }
            .onChange(of: timeline != nil, initial: true) { _, loaded in openStartingAddFormIfNeeded(loaded) }
            .sheet(item: $activeModal, onDismiss: reloadTimeline) { modalView(for: $0) }
            .confirmationDialog(
                "Delete Rate Plan?",
                isPresented: isDeletingBinding,
                titleVisibility: .visible,
                presenting: pendingDeletion,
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
                if isSyncing {
                    ProgressView().controlSize(.small)
                } else {
                    Label("Sync from Tesla", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            .disabled(isSyncing || model.isLoading)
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
                        onAddPlan: { activeModal = .editor(.add) },
                        onAiHandoff: { activeModal = .aiHandoff }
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
            onFindHistory: { activeModal = .rateHistory },
            onDismissHistory: { historyOfferDismissals.dismiss(siteID: site.id) },
            onAddRatePlan: { activeModal = .newPlan(for: data) },
            addRatePlanTitle: RateEstimatesPresentation.addRatePlanTitle(for: data),
            onChooseUtility: {
                activeModal = .estimates(RateEstimatesPresentation.utilityRowPrompt(data.estimates))
            },
            onChoosePlan: { activeModal = .estimates(.pickPlan) }
        )
        if let actionError = actionError ?? model.refreshError {
            errorBanner(actionError)
        }
        if let reattribution = data.reattribution {
            ReattributionBannerView(
                status: reattribution,
                isRetrying: isRetryingReattribution,
                onRetry: retryReattribution
            )
        }
        if let syncNotice {
            Label(syncNotice, systemImage: "checkmark.circle.fill")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
        }
        if data.teslaSync.differsFromActiveManual {
            teslaDivergenceBanner(data.teslaSync, isSyncing: isSyncing, onCheck: syncFromTesla, onSend: openTeslaSync)
        }
        if offersTeslaSyncAfterApply, data.teslaSync.syncAvailable {
            teslaSyncPromptCard(onSend: openTeslaSync, onNotNow: { offersTeslaSyncAfterApply = false })
        }
        ActiveRatePlanCardView(timeline: data, now: model.minuteTick, onChangePlan: data.supportsRatePlanSelection
            ? { activeModal = .changePlan(for: data) } : nil)
    }

    @ViewBuilder
    private func timelinePeriodsSection(_ data: SiteTariffsTimelineResponse) -> some View {
        let sortedPeriods = data.periods.sorted { $0.effectiveFrom > $1.effectiveFrom }
        if sortedPeriods.isEmpty {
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
            ForEach(Array(sortedPeriods.enumerated()), id: \.element.periodId) { index, period in
                if index > 0,
                   let gapText = RatePlanTimelineFormatting.gapDescription(
                       newer: sortedPeriods[index - 1],
                       older: period
                   ) {
                    timelineGapRow(gapText)
                }
                TariffPeriodCardView(
                    period: period,
                    currency: data.currency,
                    estimates: data.estimates,
                    onEditPlan: { activeModal = .editor(.edit(period)) },
                    onCopyPlan: { activeModal = .editor(.copy(period)) },
                    onEditDates: { activeModal = .effectiveDates(period) },
                    onDelete: { pendingDeletion = period },
                    onRestoreTesla: RatePlanSourcePresentation.canRestoreTesla(period, in: data)
                        ? { activeModal = .restore(period) } : nil
                )
                .id(period.periodId)
                comparisonRows(for: period, in: data)
            }
        }
    }

    @ViewBuilder
    private func modalView(for modal: TariffSheetModal) -> some View {
        switch modal {
        case .effectiveDates(let period):
            EffectiveDatesSheet(period: period) { periodID, patch in
                let updated = try await actions.updatePeriod(periodID, patch)
                model.accept(updated)
            }
        case .estimates(let prompt):
            RateEstimatesSetupSheet(prompt: prompt, utilityName: timeline?.estimates?.utilityName, actions: actions)
        case .rateHistory:
            rateHistorySheet
        case .changePlan, .restore:
            RatePlanChangeFlow.make(
                kind: modal.changeKind, timeline: timeline, actions: actions,
                onEnterManually: { activeModal = .editor(.add) }, onApplied: selectionApplied
            )
        case .aiHandoff:
            RatePlanAiHandoffSheet(actions: actions.aiHandoff) { model.accept($0) }
        case .fixedComparison(let row):
            FixedComparisonChangeFlow(row: row, timeline: timeline, actions: actions, onApplied: selectionApplied)
        case .teslaSync:
            TeslaSyncSheet(actions: actions.teslaSync, currency: timeline?.currency ?? "USD") { model.accept($0) }
        case .billingDay:
            billingDaySheet
        case .editor(let mode):
            RatePlanEditorFlow(
                mode: mode,
                timeZone: timeline.flatMap { TimeZone(identifier: $0.timezone) } ?? .current,
                currency: timeline?.currency ?? "USD",
                takenNames: mode.takenNames(among: timeline?.periods ?? []),
                onCreate: { writeRequest in
                    model.accept(try await actions.createPeriod(writeRequest))
                },
                onUpdate: { periodID, patch in
                    model.accept(try await actions.updatePeriod(periodID, patch))
                },
                selection: timeline?.supportsRatePlanSelection == true ? actions.selection : nil,
                onApplied: selectionApplied
            )
        }
    }

    /// The history guide's first day while the offer shows: a guide the owner hasn't dismissed for this site.
    private func historyOfferStart(_ data: SiteTariffsTimelineResponse) -> String? {
        guard !historyOfferDismissals.isDismissed(siteID: site.id) else { return nil }
        return data.estimates?.historyGuide?.historyStart
    }

    private func openStartingAddFormIfNeeded(_ timelineLoaded: Bool) {
        guard RatePlanAddFormRule.shouldOpen(
            startsAddingPlan: startsAddingPlan,
            timelineLoaded: timelineLoaded,
            alreadyOpened: didOpenStartingAddForm
        ) else { return }
        didOpenStartingAddForm = true
        activeModal = .editor(.add)
    }

    /// Estimate and editor sheets can change the plans they show, so reload when one closes.
    private func reloadTimeline() {
        Task { await model.refresh(load: actions.load) }
    }

    private var isDeletingBinding: Binding<Bool> {
        Binding(
            get: { pendingDeletion != nil },
            set: { if !$0 { pendingDeletion = nil } }
        )
    }

    @ViewBuilder
    private func deleteDialogActions(for period: TariffPeriodDTO) -> some View {
        Button("Delete Rate Plan", role: .destructive) {
            pendingDeletion = nil
            deletePeriod(period)
        }
        Button("Cancel", role: .cancel) {
            pendingDeletion = nil
        }
    }

    private func deleteDialogMessage(for period: TariffPeriodDTO) -> some View {
        Text(
            "Removing \"\(period.name)\" restores any prior Tesla or custom plan covering its dates "
                + "and recalculates historical costs."
        )
    }

    private func syncFromTesla() {
        actionError = nil
        syncNotice = nil
        isSyncing = true
        let previousTeslaPlan = timeline?.teslaSync.latestTariffId
        Task {
            do {
                let refreshed = try await actions.refreshFromTesla()
                model.accept(refreshed)
                syncNotice = TeslaDivergenceCopy.syncNotice(previousTeslaPlan: previousTeslaPlan, refreshed: refreshed)
                isSyncing = false
            } catch {
                isSyncing = false
                actionError = error.localizedDescription
            }
        }
    }

    private func retryReattribution() {
        actionError = nil
        isRetryingReattribution = true
        Task {
            do {
                model.accept(try await actions.retryReattribution())
                isRetryingReattribution = false
            } catch {
                isRetryingReattribution = false
                actionError = error.localizedDescription
            }
        }
    }

    private func deletePeriod(_ period: TariffPeriodDTO) {
        actionError = nil
        Task {
            do {
                model.accept(try await actions.deletePeriod(period.periodId))
            } catch {
                actionError = error.localizedDescription
            }
        }
    }
}
