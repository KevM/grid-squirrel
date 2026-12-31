import Foundation
import PWUsageCore
import SwiftUI

extension LoadTimingView {
    /// Everything one body pass worked out for the open job and the menu's other jobs.
    struct SmartShiftPass {
        let job: LoadProfile
        let priced: SmartShiftPricedJob
        /// Every job's answer, for the title menu.
        let answers: [String: SmartShiftAnswer]
        /// The estimate's screen; nil while a server plan answers, since the estimate wasn't run.
        let screen: SmartShiftScreen?
        /// This job's on-device estimate and screen, run now if the page didn't need them. The details sheet
        /// asks, for its notes and diagnostics.
        let onDevice: () -> (evaluation: SmartShiftEvaluation, screen: SmartShiftScreen)
        let timing: LoadTiming
        let now: Date
        let billingCycleEnd: Date
        /// What the pass was offered, kept so "Copy diagnostics" can record it.
        let balanceSourceTime: Date?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?

        var verdict: SmartShiftVerdict? { screen.flatMap(Self.verdict) }

        static func verdict(_ screen: SmartShiftScreen) -> SmartShiftVerdict? {
            if case let .verdict(verdict) = screen.content { verdict } else { nil }
        }
    }

    /// One page for every job. Until the first answer is known it shows the loading page, never an estimate
    /// that is then swapped for a plan. Jobs that haven't loaded skip the evaluation. Every job's answer reaches
    /// the title menu whichever page shows, so the menu keeps its lines while the open job loads.
    var screenContent: some View {
        let pass = response.flatMap { smartShiftPass(now: Date(), response: $0) }
        let content = pass.map {
            SmartShiftPageContent.resolve(
                $0.priced, refreshSettled: coordinator.refreshSettled, billUnavailable: coordinator.bill.isUnavailable)
        }
        let request = pass.flatMap(timelineRequest)
        let now = pass?.now ?? .now
        let ready = timeline.current(request, now: now)
        let check = ChargePlanTask(active: isSelected, request: request, issued: ready?.wire.asOf)
        let checking = isSelected && ready != nil && checkedCharges != check
        let waiting = checking || timeline.isPending(request, now: now)
            || pass.map(waitingForTimelineForecast) == true
        let scope = TimelineScope(job: pass?.job.id, site: coordinator.selectedSiteID,
                                  account: coordinator.accountScopeID, generation: coordinator.siteGeneration,
                                  location: coordinator.evLocationRevision)
        let refreshing = waiting || content == .loading || profileStore.loadState == .loading
        let canRetain = coordinator.canRequestAccountData && isSelected && !coordinator.awaitingLocationForecast
            && (ready == nil || refreshing)
        let retained = canRetain ? batteryEdit ?? previousTimeline : nil
        let snapshot = retained?.snapshot(scope: scope, now: now, pending: refreshing)
        let editing = snapshot ?? timeline.editingSnapshot(request, now: now, checking: checking)
        let answer = snapshot == nil ? content?.answer.map { simulation.timelineAnswer($0, ready: editing ?? ready) }
            : retained?.answer
        var answers = pass?.answers
        if let pass, let answer { answers?[pass.job.id] = answer }
        let route = SmartShiftScreenRoute.resolve(
            jobsUnavailable: SmartShiftJobsNotice.from(profileStore.loadState) == .unavailable,
            jobsLoading: profileStore.loadState == .loading && snapshot == nil,
            hasJob: selectedProfile != nil,
            pass: content.map { _ in answer == nil ? .waiting : .answered } ?? .missing,
            billUnavailable: coordinator.bill.isUnavailable, timelinePending: waiting && editing == nil)
        // Keep the request alive across the loading → page transition.
        return ZStack {
            switch route {
            case .jobsUnavailable: scrolling { jobsUnavailableView }
            // One place for every wait, so the page's clock runs from the first wait to the answer.
            case .loading:
                SmartShiftPageLoading(showsBattery: selectedProfile?.kind == .car, isSelected: isSelected)
            case .noJobs: scrolling { noJobsCard }
            case .page: if let pass, let answer { page(pass, answer: answer, ready: editing ?? ready) }
            case .noResponse: noResponsePage
            }
        }
        .task(id: TimelineTask(active: isSelected, retry: timelineRetry, request: request)) {
            guard isSelected else {
                if let request, timeline.isLoaded(request) { return }
                timeline.reset()
                return
            }
            await loadTimeline(request)
        }
        .task(id: check) {
            guard !Task.isCancelled, checkedCharges != check else { return }
            await resumeCharges(ready)
            if !Task.isCancelled { checkedCharges = check }
        }
        .onChange(of: refreshing || editing != nil ? nil : check, initial: true) { _, settled in
            if settled != nil, let ready, let answer {
                previousTimeline = TimelineSnapshot(baseline: ready, answer: answer)
            }
        }
        // Keep the timeline visible while the matching trip list and plan arrive.
        .task(id: !refreshing && ready == nil && snapshot != nil && batteryEdit == nil) {
            guard !refreshing, ready == nil, snapshot != nil, batteryEdit == nil,
                  await SmartShiftLoadingStory.waitForPlaceholder() else { return }
            previousTimeline = nil
        }
        .onChange(of: batteryEdit?.refreshed == true && !waiting) { _, settled in
            if settled { batteryEdit = nil }
        }
        .onChange(of: checking ? nil : answers, initial: true) { _, answers in
            if let answers { menuAnswers = answers }
        }
    }

    private func scrolling(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView {
            content()
                .padding(20)
                .frame(maxWidth: SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
        }
    }

    var jobsUnavailableView: some View {
        HomeRetryScreen(
            symbol: "wifi.exclamationmark", title: SmartShiftJobsNotice.unavailableTitle,
            message: SmartShiftJobsNotice.unavailableDetail, actionTitle: "Retry"
        ) {
            await profileStore.refresh()
        }
    }

    private var noJobsCard: some View {
        LoadTimingCard {
            Text("Add a Job").font(.headline)
            Text("Add a job to see when it's cheapest to run.").foregroundStyle(.secondary)
            Button("Add a Job", systemImage: "plus") { isProfileSheetPresented = true }
                .frame(minHeight: 44)
        }
    }

    @ViewBuilder private var noResponsePage: some View {
        let message = LoadTimingPresentation.noResponseRecommendationMessage
        let hero = SmartShiftAnswerCard(answer: SmartShiftAnswer(headline: message.title, detail: message.detail))
        if let job = selectedProfile, job.kind == .car {
            SmartShiftTimelinePage {
                hero
            } battery: {
                if let level = SmartShiftBatteryLevel(profile: job, plan: nil) {
                    SmartShiftBatteryCard(level: level) { openCarSheet(for: job, shownCharge: nil) }
                }
            } outlook: {
                missingOutlook(for: job)
                carPrompt(job)
            } footer: {}
        } else {
            scrolling { hero }
        }
    }

    /// Re-run on scroll and when the headline moves without one (notice, job or layout change).
    func heroFrameChanged(_ frame: CGRect) {
        heroTracking.frame = frame
        updateHeroVisibility()
    }

    func scrollOffsetChanged(_ visibleTop: Double) {
        heroTracking.visibleTop = visibleTop
        updateHeroVisibility()
    }

    private func updateHeroVisibility() {
        let isVisible = heroTracking.isHeroVisible
        if isVisible != heroIsVisible { heroIsVisible = isVisible }
    }

    /// Prices every saved job with the solar forecast when it's usable and with balances held still
    /// otherwise, so the title menu has a line for each, then picks the open job's answer.
    func smartShiftPass(now: Date, response: MobileBillResponse) -> SmartShiftPass? {
        guard let job = selectedProfile else { return nil }
        let timing = timing ?? LoadTiming(
            hasTariff: false, hasCycleData: false, activeIsCheapest: false, periods: [], pricingPeriods: [],
            tariffTimeline: [], nextCheaper: nil, nextCheaperPhrase: nil, nextStartPhraseByKey: [:])
        let availability = LoadTimingForecastPresentation.forecastAvailability(
            .init(state: coordinator.solarForecastState,
                  connection: coordinator.forecastConnectionForConsumers,
                  cause: coordinator.solarForecastUnavailableCause,
                  reason: coordinator.solarForecastUnavailableReason,
                  forecastFetchedAt: coordinator.publishedForecastFetchedAt,
                  now: now),
            usesAutomaticForecast: coordinator.usesAutomaticSolarForecast,
            automaticStatus: coordinator.solarLayoutStatus
        )
        // One evaluator per pass, so every Job shares the projection's plan.
        let intervals = coordinator.publishedForecastIntervals
        // Without a usable forecast, the household pattern's grid history still projects the banks.
        let context = coordinator.loadPlanningContext ?? coordinator.householdPattern
        let evaluate = SmartShiftPresentation.evaluator(.init(
            now: now, timing: timing, forecast: availability, intervals: intervals, context: context,
            balanceSourceTime: response.sources.energyDataThrough, billingCycleEnd: response.currentBill.cycleEnd,
            currencyCode: currencyCode, timeZone: timeZone
        ))
        let screenInputs = SmartShiftPresentation.ScreenInputs(
            timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
            currencyCode: currencyCode, timeZone: timeZone)
        let pricing = SmartShiftJobPricing(
            evaluate: evaluate, screen: screenInputs, refreshUnavailable: coordinator.bill.isUnavailable,
            forecastState: coordinator.evForecastState, now: now, evTrips: coordinator.evTrips,
            tripsAreKnown: coordinator.evTripsAreKnown, refreshFailed: coordinator.evForecastRefreshFailed)
        let priced = pricing.priceAll(profileStore.profiles)
        guard let selected = priced[job.id] else { return nil }
        let refreshUnavailable = coordinator.bill.isUnavailable
        func makeScreen(_ evaluation: SmartShiftEvaluation) -> SmartShiftScreen {
            SmartShiftPresentation.make(
                profile: job, result: evaluation.result, forecast: evaluation.forecast,
                refreshUnavailable: refreshUnavailable, inputs: screenInputs)
        }
        let screen = selected.evaluation.map(makeScreen)
        return SmartShiftPass(
            job: job, priced: selected, answers: priced.compactMapValues(\.answer), screen: screen,
            onDevice: {
                let evaluation = selected.evaluation ?? evaluate(job)
                return (evaluation, screen ?? makeScreen(evaluation))
            },
            timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
            balanceSourceTime: response.sources.energyDataThrough, intervals: intervals, context: context)
    }
}
