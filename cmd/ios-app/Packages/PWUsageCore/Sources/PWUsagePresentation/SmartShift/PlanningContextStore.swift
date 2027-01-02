import Foundation
import PWUsageCore

@MainActor
protocol MobileLoadPlanningDataAPI: Sendable {
    func fetchLoadPlanningContext(siteID: String) async throws -> MobileLoadPlanningContextResponse
}

/// One store per dashboard session. Bill and Smart Shift share one request per home.
@MainActor
final class PlanningContextStore {
    struct Outcome: Sendable {
        let context: LoadTimingForecastEstimator.PlanningContext?
        let unavailableReason: SolarForecastUnavailableReason?
    }

    private struct Entry {
        let response: MobileLoadPlanningContextResponse
        let fetchedAt: Date
    }

    private static let lifetime: TimeInterval = 24 * 60 * 60
    private let api: any MobileLoadPlanningDataAPI
    private let now: () -> Date
    private var cache: [String: Entry] = [:]
    private var requests: [String: Task<Outcome, Never>] = [:]

    init(api: any MobileLoadPlanningDataAPI, now: @escaping () -> Date) {
        self.api = api
        self.now = now
    }

    func load(siteID: String) async -> Outcome {
        if let cached = cachedContext(siteID: siteID, at: now()) {
            return Outcome(context: cached, unavailableReason: nil)
        }
        if let request = requests[siteID] { return await request.value }

        // Leaving a screen must not cancel a request another screen is awaiting.
        // Only the shared task commits and retires its result, once, at receive time.
        let request = Task { await fetch(siteID: siteID) }
        requests[siteID] = request
        return await request.value
    }

    /// A failed site check stops network work but keeps already verified offline data.
    func cancelRequests() {
        for request in requests.values { request.cancel() }
        requests.removeAll()
    }

    func reset() {
        cancelRequests()
        cache.removeAll()
    }

    private func fetch(siteID: String) async -> Outcome {
        // Cancelled tasks were detached by cancelRequests. A replacement may already be running.
        defer { if !Task.isCancelled { requests[siteID] = nil } }
        do {
            try Task.checkCancellation()
            let response = try await api.fetchLoadPlanningContext(siteID: siteID)
            try Task.checkCancellation()
            let receivedAt = now()
            let validated = try response.validating(siteID: siteID, now: receivedAt)
            guard validated.availability == .available, let context = validated.estimatorContext else {
                let reason = Self.enhancementReason(forReason: validated.unavailableReason)
                return Outcome(context: nil, unavailableReason: reason)
            }
            cache[siteID] = Entry(response: validated, fetchedAt: receivedAt)
            return Outcome(context: context, unavailableReason: nil)
        } catch {
            return Outcome(context: nil, unavailableReason: Self.unavailableReason(for: error))
        }
    }

    private func cachedContext(siteID: String, at date: Date) -> LoadTimingForecastEstimator.PlanningContext? {
        guard let entry = cache[siteID] else { return nil }
        let age = date.timeIntervalSince(entry.fetchedAt)
        guard age >= 0, age < Self.lifetime,
              let validated = try? entry.response.validating(siteID: siteID, now: date),
              let context = validated.estimatorContext else {
            cache[siteID] = nil
            return nil
        }
        return context
    }

    /// Why a failed request left the household profile unusable.
    private static func unavailableReason(for error: any Error) -> SolarForecastUnavailableReason {
        if let contractError = error as? MobileLoadPlanningContextResponse.ContractError {
            // Only skew is the device's fault, so only skew earns clock advice.
            // Every other contract failure would keep failing with a perfect
            // clock, and telling someone to fix their date is then a dead end.
            return contractError == .timestampSkew ? .contextInvalid : .contextMalformed
        }
        if let rejected = error as? PWUsageAPIError,
           case .requestRejected(let statusCode, _) = rejected, statusCode == 404 {
            return .serverOutdated
        }
        return .requestFailed
    }

    /// Map the server's wire reason onto our own vocabulary so the note can be
    /// specific about which half of the household profile is missing.
    private static func enhancementReason(
        forReason reason: String?
    ) -> SolarForecastUnavailableReason {
        switch reason {
        case "insufficient-history": return .insufficientHistory
        case "timestamp-misaligned": return .timestampMisaligned
        default: return .contextUnavailable
        }
    }
}
