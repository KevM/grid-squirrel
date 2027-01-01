import PWUsageCore

/// Merge only billing fields for homes whose billing settings have not changed since the fetch began.
struct BillingDayRefresh {
    private struct Settings: Equatable {
        let day: Int
        let confirmed: Bool

        init(_ site: MobileSite) {
            day = site.billingDay
            confirmed = site.billingDayConfirmed
        }
    }

    private let original: [String: Settings]

    init(sites: [MobileSite]) {
        original = Dictionary(sites.map { ($0.id, Settings($0)) }, uniquingKeysWith: { first, _ in first })
    }

    func merging(_ fetched: [MobileSite], into current: [MobileSite]) -> [MobileSite] {
        let incoming = Dictionary(fetched.map { ($0.id, Settings($0)) }, uniquingKeysWith: { first, _ in first })
        return current.map { site in
            let settings = Settings(site)
            guard original[site.id] == settings, let remote = incoming[site.id], remote != settings else {
                return site
            }
            var updated = MobileSite(
                id: site.id, name: site.name, utility: site.utility,
                billingDay: remote.day, billingDayConfirmed: remote.confirmed)
            updated.homeAdminNoticeKey = site.homeAdminNoticeKey
            return updated
        }
    }
}
