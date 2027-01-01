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

protocol BatteryReserveReadingAPI: Sendable {
    func fetchBatteryReserve(siteID: String) async throws -> BatteryReserveReading
}

extension PWUsageAPI: BatteryReserveReadingAPI {
    func fetchBatteryReserve(siteID: String) async throws -> BatteryReserveReading {
        let url = try makeSiteURL(siteID: siteID, suffix: "battery-hold/reserve")
        let data = try await transport.perform(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                                                          timeoutInterval: 15))
        return try MobileContractDecoder.make().decode(BatteryReserveReading.self, from: data)
    }
}
