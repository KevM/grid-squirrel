/// A snapshot of the homes returned by a successful sites request. The order determines
/// the fallback when a saved default is missing. Only a full install can add new homes.
public struct AuthorizedHomes: Sendable {
    public struct Selection: Equatable, Sendable {
        public let displayed: MobileSite
        public let savedID: String
    }

    public let sites: [MobileSite]
    public let ids: Set<String>
    private let byID: [String: MobileSite]

    public init(_ sites: [MobileSite]) {
        self.sites = sites
        byID = Dictionary(sites.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        ids = Set(byID.keys)
    }

    /// External destinations and the current visit may override the display, never the saved default.
    public func selection(savedID: String?, currentID: String? = nil, destinationID: String? = nil) -> Selection? {
        guard let fallback = sites.first else { return nil }
        let preferred = savedID.flatMap { byID[$0] } ?? fallback
        let displayed = destinationID.flatMap { byID[$0] } ?? currentID.flatMap { byID[$0] } ?? preferred
        return Selection(displayed: displayed, savedID: preferred.id)
    }

    /// A lightweight membership check can update notices but must not install new homes or
    /// overwrite local settings. A missing home requires the caller to discard saved access.
    public func updatingNotices(in installed: [MobileSite]) -> [MobileSite]? {
        guard installed.allSatisfy({ ids.contains($0.id) }) else { return nil }
        return installed.map { site in
            var updated = site
            updated.homeAdminNoticeKey = byID[site.id]?.homeAdminNoticeKey
            return updated
        }
    }

    public func removedNames(from previous: [MobileSite]) -> [String] {
        previous.filter { !ids.contains($0.id) }.map(\.name)
    }
}
