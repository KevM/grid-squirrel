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
        return Group {
            if pass.job.kind == .car {
                timelinePage(pass, answer: answer, reader: reader, ready: ready)
            } else {
                SmartShiftPage(onScrollOffsetChange: scrollOffsetChanged) {
                    hero(pass, answer: answer, ready: nil)
                    SmartShiftJobsOfflineNote(store: profileStore)
                } supporting: {
                    startTimes(pass)
                    SolarLocationInvitationCard(coordinator: coordinator)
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
                              ready: EvTimelineModel.Ready?) -> some View {
        SmartShiftTimelinePage(onScrollOffsetChange: scrollOffsetChanged, updatingTrips: ready?.updatingTrips == true) {
            hero(pass, answer: answer, ready: ready)
        } battery: {
            batteryCard(pass, timeline: ready, answer: answer)
            SmartShiftJobsOfflineNote(store: profileStore)
        } outlook: {
            if let ready {
                SmartShiftTimeline(ready: ready, stops: coordinator.evMapStops, reveal: {
                    reader.scrollTo($0, anchor: .top)
                }, openTrips: { key in
                    weekMap = WeekMapRoute(ready: ready, initialKey: key, showsList: true)
                }, openWeek: { key in
                    weekMap = WeekMapRoute(ready: ready, initialKey: key)
                }, returning: $weekReturn, simulation: simulation,
                previewAPI: coordinator.evCalendarAPI as? any EvPreviewAPI,
                refresh: { await coordinator.refreshAfterTripEdit() })
            } else {
                startTimes(pass)
                missingOutlook(for: pass.job, request: timelineRequest(pass))
            }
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

    @ViewBuilder
    private func batteryCard(_ pass: SmartShiftPass, timeline: EvTimelineModel.Ready? = nil,
                             answer: SmartShiftAnswer? = nil) -> some View {
        let plan = batteryPlan(for: pass)
        if let level = SmartShiftBatteryLevel(profile: pass.job, plan: plan) {
            SmartShiftBatteryCard(level: level) {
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

    @ViewBuilder
    private func startTimes(_ pass: SmartShiftPass) -> some View {
        if let verdict = pass.verdict {
            SmartShiftStartTimesSection(choices: verdict.choices, suggested: verdict.choices.first?.id ?? .recommended)
        }
    }

    var tripsTimeZone: String { coordinator.evCalendarForecast?.timeZone ?? timeZone }

    static func offersRetry(hasCalendars: Bool?, needsEfficiency: Bool, requested: Bool) -> Bool {
        hasCalendars != false && (requested || hasCalendars == nil || !needsEfficiency)
    }

    @ViewBuilder
    func missingOutlook(for job: LoadProfile, request: EvTimelineModel.Request? = nil) -> some View {
        let forecast = coordinator.evCalendarForecast
        if Self.offersRetry(hasCalendars: forecast?.hasCalendars, needsEfficiency: job.efficiencyPromptDraft != nil,
                            requested: request != nil) {
            LoadTimingCard {
                Text("Battery outlook unavailable").font(.headline)
                Button("Retry") {
                    if let request {
                        timeline.retry(request)
                        timelineRetry &+= 1
                    } else {
                        Task { await refreshAll() }
                    }
                }
                .frame(minHeight: 44)
            }
        }
        if let forecast, forecast.hasCalendars, !forecast.subscriptions.isEmpty {
            Button { openAllTrips() } label: {
                Label("All Trips", systemImage: "list.bullet").frame(maxWidth: .infinity, minHeight: 44)
            }
        }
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
