import Foundation
import PWUsageCore

struct BatteryReserveReading: Decodable, Sendable {
    let siteID: String
    let reserve: Int
    let checkedAt: Date

    func currentReserve(for site: String, at now: Date) -> Int? {
        guard siteID == site, (0 ... 100).contains(reserve),
              (0 ..< 120).contains(now.timeIntervalSince(checkedAt)) else { return nil }
        return reserve
    }
}
