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
            loadedBack: "2026-11-30",
            progress: nil,
            completedAt: nil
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

    @Test("Decodes a loading body with its walk progress and no finish time")
    func decodesLoadingProgress() throws {
        let json = """
        {
          "version": 1,
          "access": {
            "state": "loading",
            "activeDays": 40,
            "daysNeeded": 7,
            "availableOn": null,
            "blockedBy": null,
            "historyStart": "2023-03-03",
            "loadedBack": "2025-06-20",
            "progress": 0.4,
            "completedAt": null
          }
        }
        """
        let body = try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        #expect(body.access?.progress == 0.4)
        #expect(body.access?.completedAt == nil)
    }

    @Test("Decodes a covered body with the ISO time its walk finished")
    func decodesCompletedAt() throws {
        let json = """
        {
          "version": 1,
          "access": {
            "state": "covered",
            "activeDays": 400,
            "daysNeeded": 7,
            "availableOn": null,
            "blockedBy": null,
            "historyStart": "2023-03-03",
            "loadedBack": "2023-03-03",
            "progress": null,
            "completedAt": "2026-12-10T08:00:00.000Z"
          }
        }
        """
        let body = try MobileContractDecoder.make().decode(HistoryAccessBody.self, from: Data(json.utf8))
        #expect(body.access?.progress == nil)
        #expect(body.access?.completedAt == Date(timeIntervalSince1970: 1_796_889_600))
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
