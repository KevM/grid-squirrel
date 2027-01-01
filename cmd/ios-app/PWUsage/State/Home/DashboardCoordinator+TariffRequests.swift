import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func loadTariffs(conditional: Bool) async throws -> SiteTariffsTimelineResponse? {
        try await withTariffSession(recordFetchFailure: true) { session in
            let read = try await tariffRepository.fetch(session, conditional: conditional, siteStore: siteStore)
            try session.checkAccess()
            switch read {
            case .superseded:
                return tariffs.response
            case .unchanged(let cached):
                let timeline = cached?.timeline ?? tariffs.response
                recordTariffSuccess(timeline, etag: cached?.etag, siteID: session.siteID)
                return timeline
            case .changed(let entry):
                try await publishTimeline(entry, session: session, syncsCountryInBackground: conditional)
                if !conditional, let stored = entry.timeline.rateCountry, stored.source != .owner {
                    let updated = await syncSiteRateCountry(stored: stored)
                    try session.checkAccess()
                    return updated ?? entry.timeline
                }
                return entry.timeline
            }
        }
    }

    func runTariffRequest(
        _ action: (any MobileTariffDataAPI, String) async throws -> SiteTariffsTimelineResponse
    ) async throws -> SiteTariffsTimelineResponse {
        try await mutateTariffs(timeline: \.self, action)
    }

    /// Preserve the complete commit receipt while applying its validated timeline exactly once.
    func mutateTariffs<Value>(
        timeline: KeyPath<Value, SiteTariffsTimelineResponse>,
        _ action: (any MobileTariffDataAPI, String) async throws -> Value
    ) async throws -> Value {
        try await withTariffSession { session in
            let edit = try await tariffRepository.edit(
                session, siteStore: siteStore, timeline: timeline, action: action
            )
            let refreshesBill = edit.changesPricing && (bill.response != nil || scheduler[.bill] != nil)
            if refreshesBill, let running = scheduler[.bill] {
                running.cancel()
                await running.value
            }
            try session.checkAccess()
            tariffRepository.recordEdit()
            try await publishTimeline(edit.entry, session: session)
            if refreshesBill {
                await refreshBillDiscardingRunning()
                try session.checkAccess()
            }
            return edit.receipt
        }
    }

    func previewTeslaSync() async throws -> TeslaSyncPreviewDTO {
        try await withTariffSession { try await $0.previewTeslaSync() }
    }

    func commitTeslaSync(fingerprint: String) async throws -> TeslaSyncResultDTO {
        try await withTariffSession { session in
            try await session.commitTeslaSync(fingerprint: fingerprint, verify: verifyCommandAccess) {
                requiresTeslaReconnect
            }
        }
    }

    func runTariffQuery<Value>(
        _ action: (any MobileTariffDataAPI, String) async throws -> Value
    ) async throws -> Value {
        try await withTariffSession { try await $0.query(action) }
    }

    private func withTariffSession<Value>(
        recordFetchFailure: Bool = false, _ operation: (TariffSession) async throws -> Value
    ) async throws -> Value {
        guard canRequestAccountData else { throw PWUsageAPIError.signInRequired }
        guard let tariffAPI = api as? any MobileTariffDataAPI else { throw PWUsageAPIError.invalidResponse }
        let generation = siteGeneration
        let siteID = selectedSiteID
        let session = TariffSession(siteID: siteID, scope: tariffScope(siteID: siteID), api: tariffAPI) { [weak self] in
            self?.isCurrentSession(siteID: siteID, generation: generation) == true
        }
        do {
            try session.checkAccess()
            return try await operation(session)
        } catch {
            guard generation == siteGeneration else { throw CancellationError() }
            if recordFetchFailure, !Task.isCancelled {
                recordAttempt(.tariffs)
                tariffs.isUnavailable = true
                tariffs.freshReadingWait?.hasFailed = true
            }
            if error as? PWUsageAPIError == .signInRequired {
                authenticationInvalidated()
                isForeground = false
                stopTimer()
            }
            throw error
        }
    }

    func tariffScope(siteID: String) -> SolarForecastSiteScope? {
        accountScopeID.map { SolarForecastSiteScope(accountScopeID: $0, siteID: siteID) }
    }

    private func recordTariffSuccess(
        _ timeline: SiteTariffsTimelineResponse?, etag: String?, siteID: String
    ) {
        let successTime = now()
        recordAttempt(.tariffs)
        tariffs.lastSuccess = successTime
        tariffs.isRestored = false
        tariffs.isUnavailable = false
        tariffs.freshReadingWait = nil
        guard let timeline else { return }
        tariffs.response = timeline
        if savingsTimeline != timeline { savingsTimeline = timeline }
        if let stored = siteStore?.tariffs(siteID: siteID), stored.timeline == timeline, stored.etag == etag {
            siteStore?.touchTariffs(for: siteID, at: successTime)
        } else {
            siteStore?.storeTariffs(timeline, etag: etag, for: siteID, at: successTime)
        }
    }

    private func publishTimeline(
        _ entry: TariffTimelineRepository.Entry, session: TariffSession, syncsCountryInBackground: Bool = true
    ) async throws {
        recordTariffSuccess(entry.timeline, etag: entry.etag, siteID: session.siteID)
        guard let scope = session.scope else { return }
        await tariffRepository.save(entry, for: scope)
        try session.checkAccess()
        await refreshSavings(timeline: entry.timeline)
        try session.checkAccess()
        if syncsCountryInBackground, let stored = entry.timeline.rateCountry, stored.source != .owner {
            Task { [weak self] in
                guard let self, session.isCurrent() else { return }
                await syncSiteRateCountry(stored: stored)
            }
        }
    }
}
