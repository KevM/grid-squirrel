import Foundation
import Observation
import PWUsageCore

/// Owns the last usable timeline. A refresh error leaves the current plans visible.
/// A write invalidates any older reads, including those already waiting for a response.
@MainActor
@Observable
final class TariffTimelineModel {
    typealias Read = @MainActor () async throws -> SiteTariffsTimelineResponse

    struct PollKey: Equatable {
        let siteID: String
        let paused: Bool
        let interval: Duration?
        let updatedAt: String?
        let estimates: String?
    }

    private(set) var timeline: SiteTariffsTimelineResponse?
    private(set) var loadError: String?
    private(set) var refreshError: String?
    private(set) var isLoading = false
    private(set) var minuteTick = Date()
    private(set) var actionError: String?
    private(set) var syncNotice: String?
    private(set) var offersTeslaSyncAfterApply = false
    private(set) var isSyncing = false
    private(set) var isRetryingReattribution = false
    private var deletingIDs: Set<Int> = []
    @ObservationIgnored private var didCheckTesla = false
    @ObservationIgnored private var revision = 0

    var visibleError: String? { actionError ?? refreshError }

    func showsSyncOffer(for data: SiteTariffsTimelineResponse) -> Bool {
        offersTeslaSyncAfterApply && data.teslaSync.syncAvailable
    }

    func accept(_ response: SiteTariffsTimelineResponse) {
        revision += 1
        timeline = response
        loadError = nil
        refreshError = nil
    }

    func open(load: Read, checkTesla: Read) async {
        await refresh(showSpinner: timeline == nil, load: load)
        guard !Task.isCancelled, !didCheckTesla, let timeline, TeslaSyncPrompt.shouldPullOnOpen(timeline) else {
            return
        }
        didCheckTesla = true
        let start = revision
        if let response = try? await checkTesla(), !Task.isCancelled, revision == start {
            accept(response)
        }
    }

    func refresh(showSpinner: Bool = false, load: Read) async {
        if showSpinner { isLoading = true }
        defer { if showSpinner { isLoading = false } }
        revision += 1
        let start = revision
        do {
            let response = try await load()
            guard !Task.isCancelled, start == revision else { return }
            accept(response)
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, start == revision else { return }
            if timeline == nil {
                loadError = error.localizedDescription
            } else {
                refreshError = error.localizedDescription
            }
        }
    }

    private var interval: Duration? {
        RatePlansPolling.interval(
            reattribution: timeline?.reattribution?.status,
            estimates: timeline?.estimates?.status
        )
    }

    func pollingKey(siteID: String, paused: Bool) -> PollKey {
        PollKey(
            siteID: siteID, paused: paused, interval: interval,
            updatedAt: timeline?.reattribution?.updatedAt, estimates: timeline?.estimates?.status.rawValue
        )
    }

    /// The view cancels this task on a change of site, job or presented sheet.
    func poll(
        paused: () -> Bool, load: Read,
        sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async {
        while !Task.isCancelled, !paused(), let interval {
            let start = revision
            do {
                try await sleep(interval)
                guard !Task.isCancelled, !paused() else { return }
                guard revision == start else { continue }
                let response = try await load()
                guard !Task.isCancelled, !paused() else { return }
                if revision == start { accept(response) }
            } catch {
                // Background checks are best effort. Keep the visible timeline and manual retry available.
                return
            }
        }
    }

    func tickMinutes(
        now: () -> Date = { Date() },
        sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async {
        while !Task.isCancelled {
            minuteTick = now()
            let seconds = Calendar.current.component(.second, from: minuteTick)
            do {
                try await sleep(.seconds(max(1, 60 - seconds)))
            } catch {
                return
            }
        }
    }

    /// Check Tesla is a read. Sending a plan still requires the separate reviewed sync sheet.
    func checkTesla(_ pull: Read) async {
        guard !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        syncNotice = nil
        let previous = timeline?.teslaSync.latestTariffId
        if let response = await perform(pull) {
            syncNotice = TeslaDivergenceCopy.syncNotice(previousTeslaPlan: previous, refreshed: response)
        }
    }

    func retryReattribution(_ retry: Read) async {
        guard !isRetryingReattribution else { return }
        isRetryingReattribution = true
        defer { isRetryingReattribution = false }
        await perform(retry)
    }

    func delete(
        _ period: TariffPeriodDTO, using remove: @MainActor (Int) async throws -> SiteTariffsTimelineResponse
    ) async {
        let id = period.periodId
        guard deletingIDs.insert(id).inserted else { return }
        defer { deletingIDs.remove(id) }
        await perform { try await remove(id) }
    }

    @discardableResult
    private func perform(_ action: Read) async -> SiteTariffsTimelineResponse? {
        actionError = nil
        do {
            let response = try await action()
            accept(response)
            return response
        } catch is CancellationError {
            return nil
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    func selectionApplied(_ response: TariffSelectionCommitResponse, _ request: TariffSelectionRequest) {
        accept(response.timeline)
        offersTeslaSyncAfterApply = TeslaSyncPrompt.offers(afterApplying: request, timeline: response.timeline)
    }

    func dismissSyncOffer() {
        offersTeslaSyncAfterApply = false
    }
}
