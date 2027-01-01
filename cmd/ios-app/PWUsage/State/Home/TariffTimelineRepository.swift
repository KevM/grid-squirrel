import Foundation
import PWUsageCore

/// A request keeps the original home and authorization generation across cache and network waits.
@MainActor
struct TariffSession {
    let siteID: String
    let scope: SolarForecastSiteScope?
    let api: any MobileTariffDataAPI
    let isCurrent: () -> Bool

    func checkAccess() throws {
        guard isCurrent(), !Task.isCancelled else { throw CancellationError() }
    }

    func query<Value>(_ action: (any MobileTariffDataAPI, String) async throws -> Value) async throws -> Value {
        try checkAccess()
        let result = try await action(api, siteID)
        try checkAccess()
        return result
    }
}

/// Resolves conditional reads and persists validated timelines for the dashboard session.
@MainActor
final class TariffTimelineRepository {
    struct Entry {
        let timeline: SiteTariffsTimelineResponse
        let etag: String?
    }

    enum Read {
        case unchanged(Entry?)
        case changed(Entry)
        case superseded
    }

    private let store: RatePlanTimelineStore
    // Order reads by start and edits by publication. A late response must not
    // replace a newer result or revive the validator from before an edit.
    private var sequence = 0
    private var lastChange = 0

    init(store: RatePlanTimelineStore) {
        self.store = store
    }

    func saved(for scope: SolarForecastSiteScope?) async -> SavedRatePlanTimeline? {
        guard let scope, let saved = try? await store.saved(scope: scope),
              (try? saved.timeline.validating(siteID: scope.siteID)) != nil else { return nil }
        return saved
    }

    func fetch(
        _ session: TariffSession, conditional: Bool, siteStore: SiteStore?
    ) async throws -> Read {
        sequence += 1
        let read = sequence
        let cachedRevision = lastChange
        let cached = conditional ? await cachedEntry(session, siteStore: siteStore) : nil
        try session.checkAccess()
        guard read > lastChange else { return .superseded }
        let response: TimelineFetch
        do {
            response = try await session.query { api, siteID in
                try await api.fetchTariffTimeline(siteID: siteID, knownETag: cached?.etag)
            }
        } catch {
            // A transient failure from an older read must not mark a successful edit unavailable.
            try session.checkAccess()
            if read < lastChange, error as? PWUsageAPIError != .signInRequired { return .superseded }
            throw error
        }
        guard read > lastChange else { return .superseded }
        switch response {
        case .unchanged:
            guard conditional else { throw PWUsageAPIError.invalidResponse }
            guard cachedRevision == lastChange else { return .superseded }
            return .unchanged(cached)
        case .changed(let timeline, let etag):
            let validated = try timeline.validating(siteID: session.siteID)
            lastChange = read
            return .changed(Entry(timeline: validated, etag: etag))
        }
    }

    /// Keep the timeline and its validator together, even if the widget cache has a different version.
    private func cachedEntry(_ session: TariffSession, siteStore: SiteStore?) async -> Entry? {
        if let saved = await saved(for: session.scope) {
            return Entry(timeline: saved.timeline, etag: saved.etag)
        }
        guard let stored = siteStore?.tariffs(siteID: session.siteID),
              let timeline = try? stored.timeline.validating(siteID: session.siteID) else { return nil }
        return Entry(timeline: timeline, etag: stored.etag)
    }

    func recordEdit() {
        sequence += 1
        lastChange = sequence
    }

    func save(_ entry: Entry, for scope: SolarForecastSiteScope) async {
        try? await store.save(entry.timeline, etag: entry.etag, scope: scope)
    }

    /// Keep the server receipt intact. Only the validated timeline may enter the caches.
    struct Edit<Receipt> {
        let receipt: Receipt
        let entry: Entry
        let changesPricing: Bool
    }

    func edit<Receipt>(
        _ session: TariffSession, siteStore: SiteStore?,
        timeline: KeyPath<Receipt, SiteTariffsTimelineResponse>,
        action: (any MobileTariffDataAPI, String) async throws -> Receipt
    ) async throws -> Edit<Receipt> {
        let previous = await cachedEntry(session, siteStore: siteStore)?.timeline
        let receipt = try await session.query(action)
        let validated = try receipt[keyPath: timeline].validating(siteID: session.siteID)
        // An edit has no read validator. Reusing the prior ETag could hide a later change.
        return Edit(receipt: receipt, entry: Entry(timeline: validated, etag: nil),
                    changesPricing: Self.billInputsChanged(from: previous, to: validated))
    }

    private static func billInputsChanged(
        from previous: SiteTariffsTimelineResponse?, to current: SiteTariffsTimelineResponse
    ) -> Bool {
        guard let previous else { return true }
        return previous.periods != current.periods
            || previous.currency != current.currency
            || previous.timezone != current.timezone
            || previous.holidayDates != current.holidayDates
            || previous.reattribution != current.reattribution
    }
}
