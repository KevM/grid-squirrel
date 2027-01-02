import Foundation
import PWUsageCore

enum BatteryHoldFixture {
    static let holdJSON = #"{"id":1,"site_id":"site-1","status":"active","mode":"auto","original_reserve":20,"# +
        #""target_reserve":80,"created_at":"2026-10-02T12:00:00.000Z","# +
        #""safety_expires_at":"2026-10-02T20:00:00.000Z","cancelled_observed_reserve":null}"#

    static func hold(cancelled: Bool = false) throws -> BatteryHold {
        let json = cancelled ? holdJSON
            .replacingOccurrences(of: "\"active\"", with: "\"cancelled\"")
            .replacingOccurrences(of: "\"cancelled_observed_reserve\":null",
                                  with: "\"cancelled_observed_reserve\":45") : holdJSON
        return try MobileContractDecoder.make().decode(BatteryHold.self, from: Data(json.utf8))
    }
}
