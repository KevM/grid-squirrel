import Foundation
import PWUsageCore

/// Only one external destination may wait for the account's verified homes.
enum PendingNavigation: Equatable {
    case batteryHold(String)
    case smartShift(SmartShiftLinkTarget)

    var siteID: String? {
        switch self {
        case .batteryHold(let id): id
        case .smartShift(let target): target.siteID
        }
    }
}

struct SmartShiftLinkTarget: Equatable, Sendable {
    let siteID: String?
    let jobID: String?
}

enum SmartShiftLink {
    static func target(from url: URL) -> SmartShiftLinkTarget? {
        guard url.scheme == Brand.legacyURLScheme, url.host == "smart-shift" else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let siteID = items.first(where: { $0.name == "siteId" })?.value?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let jobID = items.first(where: { $0.name == "jobId" })?.value?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return SmartShiftLinkTarget(
            siteID: siteID?.isEmpty == false ? siteID : nil,
            jobID: jobID?.isEmpty == false ? jobID : nil
        )
    }
}
