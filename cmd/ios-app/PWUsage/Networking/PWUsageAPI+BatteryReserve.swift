import Foundation
import PWUsageCore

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
