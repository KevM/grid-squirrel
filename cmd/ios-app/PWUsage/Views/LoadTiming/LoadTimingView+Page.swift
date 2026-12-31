import PWUsageCore
import SwiftUI

/// The shared page for the open job: notice, answer, battery, then its trips or start times.
extension LoadTimingView {
    func page(_ pass: SmartShiftPass, answer: SmartShiftAnswer, ready: EvTimelineModel.Ready?) -> some View {
        ScrollViewReader { reader in
            jobPage(pass, answer: answer, reader: reader, ready: ready)
        }
    }

    private func jobPage(_ pass: SmartShiftPass, answer: SmartShiftAnswer, reader: ScrollViewProxy,
                         ready: EvTimelineModel.Ready?) -> some View {
        let refresh = SmartShiftRefreshTimes.next(
            comparison: pass.priced.plan == nil ? pass.priced.evaluation?.result.comparison : nil,
            plan: pass.priced.plan, planExpiry: coordinator.evForecastState.nextPlanExpiry(now: pass.now),
            now: pass.now)
        let summary = tripSummary(for: pass.job, now: pass.now, hasPlan: pass.priced.plan != nil)
        return Group {
            if let ready {
                timelinePage(pass, answer: answer, reader: reader, ready: ready)
            } else {
                let hasMap = summary.map(tripsHaveMap) ?? false
                SmartShiftPage(supportingScrolls: !hasMap, onScrollOffsetChange: scrollOffsetChanged) {
                    hero(pass, answer: answer, ready: nil)
                    if !usesHouseholdPlanOnly(pass) { batteryCard(pass) }
                    SmartShiftJobsOfflineNote(store: profileStore)
                } wideLeading: {
                    if let summary, hasMap {
                        tripsList(summary)
                        supportingCards(pass, summary: summary)
                    }
                } supporting: {
                    supporting(pass, summary: summary, hasMap: hasMap)
                } footer: {
                    detailsRow(pass)
                }
            }
        }
        // A new job starts at the top, with a headline to track.
        .id(pass.job.id)
        .overlay(alignment: .bottom) {
            if let ready {
                if ready.updatingTrips {
                    TimelineUpdateNotice()
                } else {
                    TripUndoBanner(model: ready.editor)
                }
            }
        }
        // A trip that leaves the list can't stay picked. (Another job's pick and a pick whose trip is gone are
        // also dealt with in the body, which stays while the loading page replaces this one.)
        .onChange(of: summary?.next.map(\.stableKey) ?? []) { _, keys in tripMap.selection.reconcile(with: keys) }
        // The counter is part of the id, so a scheduled refresh re-runs the pass and re-arms the task.
        .task(id: RefreshKey(dueAt: refresh, count: staleRefreshes)) {
            guard let refresh else { return }
            // A second past the boundary, so the next pass sees it as passed.
            let delay = max(0, refresh.timeIntervalSinceNow) + 1
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            staleRefreshes &+= 1
        }
    }

    private func timelinePage(_ pass: SmartShiftPass, answer: SmartShiftAnswer, reader: ScrollViewProxy,
                              ready: EvTimelineModel.Ready) -> some View {
        SmartShiftTimelinePage(onScrollOffsetChange: scrollOffsetChanged, updatingTrips: ready.updatingTrips) {
            hero(pass, answer: answer, ready: ready)
        } battery: {
            batteryCard(pass, timeline: ready, answer: answer)
            SmartShiftJobsOfflineNote(store: profileStore)
        } outlook: {
            SmartShiftTimeline(ready: ready, stops: coordinator.evMapStops, reveal: {
                reader.scrollTo($0, anchor: .top)
            }, openTrips: { key in
                weekMap = WeekMapRoute(ready: ready, initialKey: key, showsList: true)
            }, openWeek: { key in
                weekMap = WeekMapRoute(ready: ready, initialKey: key)
            }, returning: $weekReturn, simulation: simulation,
            previewAPI: coordinator.evCalendarAPI as? any EvPreviewAPI,
            refresh: { await coordinator.refreshAfterTripEdit() })
            carPrompt(pass.job)
            SolarLocationInvitationCard(coordinator: coordinator)
        } footer: {
            detailsRow(pass)
        }
    }

    private func detailsRow(_ pass: SmartShiftPass) -> some View {
        let snapshot = detailsSnapshotBuilder(pass)
        return SmartShiftDetailsRow { detailsSnapshot = snapshot() }
    }

    // MARK: - Primary

    @ViewBuilder
    private func hero(_ pass: SmartShiftPass, answer: SmartShiftAnswer, ready: EvTimelineModel.Ready?) -> some View {
        if let notice = notice(for: pass) {
            SmartShiftNoticeView(
                notice: notice,
                onOpenCalendarSettings: { isCalendarSettingsPresented = true },
                onConfirmCharge: confirmCharge,
                onDismissCharge: { prompt in
                    Task { await coordinator.dismissDetectedEvCharge(chargeEndedAt: prompt.chargeEndedAt) }
                })
        }
        SmartShiftAnswerCard(answer: answer, restore: {
            if let ready { simulation.restoreRecommendation(ready) }
        }, error: simulation.saveError)
            .disabled(ready?.updatingTrips == true)
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(SmartShiftPageLayout.scrollSpace))
            } action: {
                // The bar's answer and the headline's frame belong to this job from the first measurement.
                if barAnswer.ownerJobID != pass.job.id { barAnswer.claim(for: pass.job.id) }
                heroFrameChanged($0)
            }
            .onChange(of: answer.barHeadline, initial: true) { _, headline in
                barAnswer.show(headline, for: pass.job.id)
            }
            .onDisappear {
                // After a switch the new page may have set these first; only the leaving job's own go.
                if barAnswer.release(for: pass.job.id) { heroTracking.frame = .zero }
            }
    }

    // Without a personal calendar the forecast takes the place of the trips panel on iPad.
    private func usesHouseholdPlanOnly(_ pass: SmartShiftPass) -> Bool {
        pass.priced.plan != nil && coordinator.evCalendarForecast?.subscriptions.isEmpty == true
    }

    private var hasPersonalCalendar: Bool {
        guard let forecast = coordinator.evCalendarForecast else { return false }
        return forecast.hasCalendars && !forecast.subscriptions.isEmpty
    }

    @ViewBuilder
    private func batteryCard(_ pass: SmartShiftPass, timeline: EvTimelineModel.Ready? = nil,
                             answer: SmartShiftAnswer? = nil) -> some View {
        let plan = batteryPlan(for: pass)
        if let level = SmartShiftBatteryLevel(profile: pass.job, plan: plan) {
            let projection = timeline != nil || pass.priced.plan == nil ? nil : plan.flatMap {
                EvBatteryProjection(
                    plan: $0,
                    efficiency: pass.job.carSettings?.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency,
                    now: pass.now, timeZoneID: tripsTimeZone)
            }
            SmartShiftBatteryCard(level: level, projection: projection) {
                // The sheet opens on the level the card shows, not the job's older saved one.
                let shown = plan == nil ? nil : level.percent
                if let timeline, let answer { batteryEdit = TimelineSnapshot(baseline: timeline, answer: answer) }
                openCarSheet(for: pass.job, shownCharge: shown)
            }
        }
    }

    /// The open car's own plan, for its battery level: the one behind the answer, or a loaded forecast's.
    /// Never another car's, and never one made before the owner set the level.
    private func batteryPlan(for pass: SmartShiftPass) -> EvVehicleChargePlan? {
        let beforeEdit = forecastsBeforeEdit[pass.job.id]
        if let plan = pass.priced.plan {
            let predatesEdit = beforeEdit != nil && beforeEdit == coordinator.evForecastState.forecast?.generatedAt
            return predatesEdit ? nil : plan
        }
        return SmartShiftBatteryLevel.serverPlan(
            in: coordinator.loadedEvForecast, jobID: pass.job.id, now: pass.now, predatingEdit: beforeEdit)
    }

    // MARK: - Notices

    private func notice(for pass: SmartShiftPass) -> SmartShiftNotice? {
        let isCar = pass.job.kind == .car
        return SmartShiftNotice.first(
            isOutOfDate: isCar && SmartShiftNotice.isOutOfDate(
                state: coordinator.evForecastState, refreshFailed: coordinator.evForecastRefreshFailed),
            forecast: isCar ? coordinator.evCalendarForecast : nil,
            detected: coordinator.loadedEvForecast?.detectedCharge)
    }

    private func confirmCharge(_ candidate: EvDetectedChargeCandidate, _ prompt: EvDetectedChargePrompt) {
        guard !confirmingCharge else { return }
        confirmingCharge = true
        Task {
            defer { confirmingCharge = false }
            await coordinator.confirmDetectedEvCharge(
                vehicleJobID: candidate.vehicleJobId, socPct: candidate.estimatedSocPct,
                chargeEndedAt: prompt.chargeEndedAt, profileStore: profileStore)
        }
    }

    // MARK: - Supporting

    /// Routed trips remain available alongside an on-device answer.
    @ViewBuilder
    private func supporting(_ pass: SmartShiftPass, summary: EvTripSummary?, hasMap: Bool) -> some View {
        if let summary {
            tripMapView(summary)
        }
        // With a map, two columns give the right side to it alone and these cards move to the left.
        SmartShiftHiddenInTwoColumns(isHidden: hasMap) { supportingCards(pass, summary: summary) }
    }

    @ViewBuilder
    private func supportingCards(_ pass: SmartShiftPass, summary: EvTripSummary?) -> some View {
        if usesHouseholdPlanOnly(pass) { batteryCard(pass) }
        carPrompt(pass.job)
        if let verdict = pass.verdict {
            SmartShiftStartTimesSection(choices: verdict.choices, suggested: verdict.choices.first?.id ?? .recommended)
        }
        // A car with a calendar but an on-device answer still reaches its trips.
        if pass.job.kind == .car, summary == nil, hasPersonalCalendar {
            SmartShiftSeeAllTripsCard { openAllTrips() }
        }
        SolarLocationInvitationCard(coordinator: coordinator)
    }

    func tripSummary(for job: LoadProfile, now: Date, hasPlan: Bool) -> EvTripSummary? {
        guard job.kind == .car, hasPersonalCalendar else { return nil }
        let summary = EvTripSummary(trips: coordinator.evTrips, jobID: job.id, now: now)
        return summary.shouldShow(hasPlan: hasPlan) ? summary : nil
    }

    var tripsTimeZone: String { coordinator.evCalendarForecast?.timeZone ?? timeZone }

    /// Whether any shown trip has a stop in memory, which is what makes room for a map.
    func tripsHaveMap(_ summary: EvTripSummary) -> Bool {
        !SmartShiftTripFraming.stops(
            for: summary.next.map(\.stableKey), in: coordinator.evMapStops?.stops ?? []).isEmpty
    }

    func tripMapView(_ summary: EvTripSummary) -> some View {
        SmartShiftTripMap(
            summary: summary, timeZoneID: tripsTimeZone, mapStops: coordinator.evMapStops, state: $tripMap,
            onSeeAll: { openAllTrips() })
    }

    func tripsList(_ summary: EvTripSummary) -> some View {
        SmartShiftTripsSection(
            summary: summary, timeZoneID: tripsTimeZone,
            selectedKey: tripMap.selection.pick(among: summary.next.map(\.stableKey)),
            onSelect: { tripMap.selection.tap($0.stableKey) }, onSeeAll: { openAllTrips() })
    }

    @ViewBuilder
    func carPrompt(_ job: LoadProfile) -> some View {
        if job.kind == .car, let forecast = coordinator.evCalendarForecast {
            if !forecast.hasCalendars {
                SmartShiftCalendarInvitation { isCalendarSettingsPresented = true }
            } else if let draft = job.efficiencyPromptDraft {
                SmartShiftEfficiencyPrompt { openJobEditor(draft, efficiencyFirst: true) }
            }
        }
    }
}

private struct TimelineUpdateNotice: View {
    @State private var visible = false

    var body: some View {
        HStack {
            ProgressView().controlSize(.small)
            Text("Updating battery outlook…").font(.subheadline)
        }
        .padding().background(.regularMaterial, in: Capsule()).padding(.bottom, 8)
        .allowsHitTesting(false)
        .opacity(visible ? 1 : 0)
        .accessibilityHidden(!visible)
        .task {
            if await SmartShiftLoadingStory.waitForPlaceholder() { visible = true }
        }
    }
}
