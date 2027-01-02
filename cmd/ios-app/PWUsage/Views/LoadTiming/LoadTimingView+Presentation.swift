import Foundation
import PWUsageCore
import SwiftUI

extension LoadTimingView {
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
        let scope = TimelineScope(job: pass?.job.id, site: coordinator.selectedSiteID,
                                  account: coordinator.accountScopeID, generation: coordinator.siteGeneration,
                                  location: evCalendar.locationRevision)
        let context = EvTimelineModel.PageContext(
            now: now, scope: scope, jobs: profileStore.loadState, hasJob: selectedProfile != nil,
            billUnavailable: coordinator.bill.isUnavailable, canRequest: coordinator.canRequestAccountData,
            isSelected: isSelected, awaitingLocation: evCalendar.awaitingLocationForecast,
            awaitingForecast: pass.map(waitingForTimelineForecast) == true)
        let history = EvTimelineModel.PageHistory(
            checked: checkedCharges, edit: batteryEdit, previous: previousTimeline)
        let display = timeline.resolvePage(context, history: history, request: request, content: content,
                                           simulation: simulation)
        let answers = pass?.menuAnswers(displaying: display.answer)
        // Keep the request alive across the loading → page transition.
        return ZStack {
            switch display.route {
            case .jobsUnavailable: scrolling { jobsUnavailableView }
            // One place for every wait, so the page's clock runs from the first wait to the answer.
            case .loading:
                SmartShiftPageLoading(showsBattery: selectedProfile?.kind == .car, isSelected: isSelected)
            case .noJobs: scrolling { noJobsCard }
            case .page: if let pass, let answer = display.answer { page(pass, answer: answer, ready: display.timeline) }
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
        .task(id: display.check) {
            guard !Task.isCancelled, checkedCharges != display.check else { return }
            await resumeCharges(display.ready)
            if !Task.isCancelled { checkedCharges = display.check }
        }
        .onChange(of: display.settledCheck, initial: true) { _, settled in
            if settled != nil, let ready = display.ready, let answer = display.answer {
                previousTimeline = TimelineSnapshot(baseline: ready, answer: answer)
            }
        }
        // Keep the timeline visible while the matching trip list and plan arrive.
        .task(id: display.expiresPlaceholder) {
            guard display.expiresPlaceholder,
                  await SmartShiftLoadingStory.waitForPlaceholder() else { return }
            previousTimeline = nil
        }
        .onChange(of: display.finishedEdit) { _, settled in
            if settled { batteryEdit = nil }
        }
        .onChange(of: display.checking ? nil : answers, initial: true) { _, answers in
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
                missingOutlook()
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
        let solar = coordinator.solar
        let planning = SmartShiftPass.Planning(
            response: response,
            refreshUnavailable: coordinator.bill.isUnavailable, forecast: evCalendar.forecast,
            solar: .init(state: solar.state, connection: solar.consumerConnection,
                         cause: solar.unavailableCause, reason: solar.unavailableReason,
                         forecastFetchedAt: solar.fetchedAt, now: now),
            automatic: solar.usesAutomaticForecast, layout: solar.layoutStatus, intervals: solar.intervals,
            context: solar.loadPlanningContext ?? solar.householdPattern)
        return planning.plan(selected: selectedProfile, jobs: profileStore.profiles)
    }
}
