import Foundation
import PWUsageCore

enum SiteDaysFixture {
    static func decode(
        day: String, start: String, slotCount: Int, timeZone: String = "Australia/Lord_Howe"
    ) throws -> SiteDaysResponse {
        let slots = Array(repeating: "1", count: slotCount).joined(separator: ",")
        let json = #"{"version":1,"timeZone":"\#(timeZone)","days":[{"day":"\#(day)","#
            + #""dayStart":"\#(start)","status":"complete","fetchedAt":"\#(start)","solarWh":[\#(slots)],"#
            + #""loadWh":[\#(slots)],"gridWh":[\#(slots)],"batteryWh":[\#(slots)],"batterySoc":[\#(slots)]}]}"#
        return try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: Data(json.utf8))
    }
}
