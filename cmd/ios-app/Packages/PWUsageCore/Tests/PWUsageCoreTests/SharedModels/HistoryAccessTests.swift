import Foundation
@testable import PWUsageCore
import Testing

@Suite("History access contract")
struct HistoryAccessTests {
    @Test("Decodes a locked body that names the rate plan as the blocker")
    func decodesRatePlanBlocker() throws {
        let json = """
        {
          "version": 1,
          "access": {
            "state": "locked",
            "activeDays": 3,
            "daysNeeded": 7,
            "availableOn": null,
            "blockedBy": "rate_plan",
            "historyStart": "2024-02-14",
            "loadedBack": "2026-11-30"
          }
        }
        """
        let body = try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        #expect(body.access == HistoryAccess(
            state: .locked,
            activeDays: 3,
            daysNeeded: 7,
            availableOn: nil,
            blockedBy: .ratePlan,
            historyStart: "2024-02-14",
            loadedBack: "2026-11-30"
        ))
    }

    @Test("Decodes a covered body with no blocker and no loaded-back day")
    func decodesCoveredBody() throws {
        let json = """
        {
          "version": 1,
          "access": {
            "state": "covered",
            "activeDays": 9,
            "daysNeeded": 7,
            "availableOn": null,
            "blockedBy": null,
            "historyStart": "2024-02-14",
            "loadedBack": null
          }
        }
        """
        let body = try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        #expect(body.access?.state == .covered)
        #expect(body.access?.blockedBy == nil)
        #expect(body.access?.loadedBack == nil)
    }

    @Test("A null access decodes to nil")
    func decodesNullAccess() throws {
        let json = #"{ "version": 1, "access": null }"#
        let body = try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        #expect(body.access == nil)
    }

    @Test("Rejects an unknown access state instead of defaulting it")
    func rejectsUnknownState() {
        let json = """
        {
          "version": 1,
          "access": {
            "state": "pending",
            "activeDays": 0,
            "daysNeeded": 7,
            "availableOn": null,
            "blockedBy": null,
            "historyStart": "2024-02-14",
            "loadedBack": null
          }
        }
        """
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        }
    }

    @Test("Rejects an unsupported envelope version")
    func rejectsUnsupportedVersion() {
        let json = #"{ "version": 2, "access": null }"#
        #expect(throws: DecodingError.self) {
            try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        }
    }
}
