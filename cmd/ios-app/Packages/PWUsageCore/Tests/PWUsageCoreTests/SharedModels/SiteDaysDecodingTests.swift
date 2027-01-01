import Foundation
import PWUsageCore
import Testing

@Suite("Site days decoding")
struct SiteDaysDecodingTests {
    @Test("Full-hour daylight-saving transition days remain valid", arguments: [false, true])
    func fullHourTransitionDecodes(isSpringForward: Bool) throws {
        let day = isSpringForward ? "2026-03-08" : "2026-11-01"
        let start = isSpringForward ? "2026-03-08T06:00:00Z" : "2026-11-01T05:00:00Z"
        let response = try SiteDaysFixture.decode(
            day: day, start: start, slotCount: isSpringForward ? 276 : 300, timeZone: "America/Chicago"
        )
        #expect(response.days.count == 1)
    }

    @Test("An ordinary day still has 288 slots")
    func ordinaryDayDecodes() throws {
        let response = try SiteDaysFixture.decode(day: "2026-10-05", start: "2026-10-04T13:00:00Z", slotCount: 288)
        #expect(response.days.count == 1)
    }

    @Test("Slot counts must match the site's actual day length", arguments: [0, 281, 283, 288, 294, 300])
    func mismatchedSlotCountsAreRejected(slotCount: Int) {
        #expect(throws: DecodingError.self) {
            try SiteDaysFixture.decode(day: "2026-10-04", start: "2026-10-03T13:30:00Z", slotCount: slotCount)
        }
    }

    @Test("A missing day decodes without series keys")
    func missingDayDecodes() throws {
        let json = #"{"version":1,"timeZone":"UTC","days":[{"day":"2026-10-05","#
            + #""dayStart":"2026-10-05T00:00:00Z","status":"missing","final":false,"fetchedAt":null}]}"#
        let response = try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: Data(json.utf8))
        let day = try #require(response.days.first)
        #expect(day.status == .missing)
        #expect(!day.final)
        #expect(day.totals == nil)
        #expect(day.solarWh.isEmpty)
    }

    @Test("A complete day decodes final and totals")
    func completeDayDecodesFinalAndTotals() throws {
        let slots = Array(repeating: "1", count: 288).joined(separator: ",")
        let json = #"{"version":1,"timeZone":"UTC","days":[{"day":"2026-10-05","#
            + #""dayStart":"2026-10-05T00:00:00Z","status":"complete","final":true,"fetchedAt":"2026-10-06T00:00:00Z","#
            + #""solarWh":[\#(slots)],"loadWh":[\#(slots)],"gridWh":[\#(slots)],"batteryWh":[\#(slots)],"#
            + #""batterySoc":[\#(slots)],"totals":{"solarWh":288,"loadWh":288,"importWh":288,"#
            + #""exportWh":0,"chargeWh":288,"dischargeWh":0}}]}"#
        let response = try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: Data(json.utf8))
        let day = try #require(response.days.first)
        #expect(day.final)
        #expect(day.totals == DayEnergyTotals(
            solarWh: 288, loadWh: 288, importWh: 288, exportWh: 0, chargeWh: 288, dischargeWh: 0
        ))
    }

    @Test("A non-missing day without series still fails to decode")
    func nonMissingDayWithoutSeriesThrows() {
        let json = #"{"version":1,"timeZone":"UTC","days":[{"day":"2026-10-05","#
            + #""dayStart":"2026-10-05T00:00:00Z","status":"complete","final":true,"fetchedAt":null}]}"#
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: Data(json.utf8))
        }
    }

    @Test("A response mixing a 288-slot day and a missing day passes the slot check")
    func mixedResponseDecodes() throws {
        let slots = Array(repeating: "1", count: 288).joined(separator: ",")
        let json = #"{"version":1,"timeZone":"UTC","days":[{"day":"2026-10-05","#
            + #""dayStart":"2026-10-05T00:00:00Z","status":"complete","final":true,"fetchedAt":null,"#
            + #""solarWh":[\#(slots)],"loadWh":[\#(slots)],"gridWh":[\#(slots)],"batteryWh":[\#(slots)],"#
            + #""batterySoc":[\#(slots)]},{"day":"2026-10-06","dayStart":"2026-10-06T00:00:00Z","#
            + #""status":"missing","final":false,"fetchedAt":null}]}"#
        let response = try MobileContractDecoder.make().decode(SiteDaysResponse.self, from: Data(json.utf8))
        #expect(response.days.map(\.status) == [.complete, .missing])
    }
}
