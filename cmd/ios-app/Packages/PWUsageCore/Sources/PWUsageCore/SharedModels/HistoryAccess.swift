import Foundation

/// The full-history access state: the client half of `cmd/next-app/src/lib/full-history/history-access-contract.ts`.
/// Change both sides in the same PR; the names and raw values are the wire values.
public struct HistoryAccess: Decodable, Equatable, Sendable {
    public enum State: String, Decodable, Sendable {
        case covered, locked, available, loading
    }

    /// Why a locked offer cannot show yet. Never present on `covered`.
    public enum Blocker: String, Decodable, Sendable {
        case ratePlan = "rate_plan"
        case tesla
        case noData = "no_data"
    }

    public let state: State
    /// Active days (days with samples) so far.
    public let activeDays: Int
    public let daysNeeded: Int
    /// Site-local YYYY-MM-DD; only when locked by the 14-day rule alone.
    public let availableOn: String?
    public let blockedBy: Blocker?
    /// Site-local YYYY-MM-DD.
    public let historyStart: String
    /// Oldest stored non-empty day, site-local YYYY-MM-DD.
    public let loadedBack: String?
    /// Fraction 0 to 0.99 of the walk done; only on `loading`, nil without a started walk.
    public let progress: Double?
    /// When the walk finished; only on `covered` after a finished walk.
    public let completedAt: Date?

    public init(
        state: State,
        activeDays: Int,
        daysNeeded: Int,
        availableOn: String?,
        blockedBy: Blocker?,
        historyStart: String,
        loadedBack: String?,
        progress: Double?,
        completedAt: Date?
    ) {
        self.state = state
        self.activeDays = activeDays
        self.daysNeeded = daysNeeded
        self.availableOn = availableOn
        self.blockedBy = blockedBy
        self.historyStart = historyStart
        self.loadedBack = loadedBack
        self.progress = progress
        self.completedAt = completedAt
    }
}

/// The `{ "version": 1, "access": ... }` answer of `POST /api/site/{id}/activity` and
/// `POST /api/site/{id}/history/opt-in`. A null `access` means the site has no offer to show.
public struct HistoryAccessBody: Decodable, Equatable, Sendable {
    public let access: HistoryAccess?

    private enum CodingKeys: String, CodingKey { case version, access }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        guard try values.decode(Int.self, forKey: .version) == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .version, in: values, debugDescription: "Unsupported version")
        }
        // Required key: the server always sends `access`, as an object or null.
        access = try values.decode(HistoryAccess?.self, forKey: .access)
    }
}

/// The two calls that return a site's full-history access: the activity record the dashboard makes,
/// and the owner's opt-in. Both answer the same `HistoryAccess?`.
public protocol FullHistoryAPI: Sendable {
    func recordSiteActivity(siteID: String) async throws -> HistoryAccess?
    func optInFullHistory(siteID: String) async throws -> HistoryAccess?
    /// Reads the current state without counting a day or starting a walk; the loading indicator polls it.
    func historyAccess(siteID: String) async throws -> HistoryAccess?
}
