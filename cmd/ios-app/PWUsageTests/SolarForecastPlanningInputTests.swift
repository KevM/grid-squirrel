import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Solar forecast planning input")
struct SolarForecastPlanningInputTests {
    private func input(
        zone: String? = "UTC", billZone: String? = "UTC", site: String? = "home", bill: Bool = true,
        reason: SolarForecastUnavailableReason? = nil
    ) -> SolarForecastPlanningInput {
        SolarForecastPlanningInput(
            context: zone.map { .init(timeZone: $0, slots: [], asOf: Date(timeIntervalSince1970: 1_800_000_000)) },
            unavailableReason: reason, billSucceeded: bill, billSiteID: site, billTimeZone: billZone)
    }

    @Test("Valid planning hands the provider the matched site's time zone")
    func valid() throws {
        let plan = input(zone: "America/Chicago", billZone: "America/Chicago")
        guard case .ready(let context, let timeZone) = plan.resolve(for: "home") else {
            Issue.record("Expected a usable planning context")
            return
        }
        #expect(context == plan.context)
        #expect(timeZone.identifier == "America/Chicago")
    }

    @Test("A missing or mismatched bill cannot price a different home")
    func mismatch() {
        for plan in [input(site: nil), input(site: "cabin"), input(billZone: nil),
                     input(billZone: "America/Chicago"), input(zone: "Bad/Zone", billZone: "Bad/Zone")] {
            guard case .unavailable(let reason) = plan.resolve(for: "home") else {
                Issue.record("Unexpectedly matched a different home or time zone")
                continue
            }
            #expect(reason == .siteMismatch)
        }
    }

    @Test("Keep the specific planning diagnosis when the bill also failed")
    func diagnostics() {
        let cases: [(SolarForecastPlanningInput, SolarForecastUnavailableReason)] = [
            (input(zone: nil, bill: false, reason: .insufficientHistory), .insufficientHistory),
            (input(zone: nil, bill: false), .billUnavailable),
            (input(zone: nil), .contextUnavailable),
            (input(bill: false), .billUnavailable),
            (input(site: "cabin", reason: .contextInvalid), .contextInvalid)
        ]
        for (plan, expected) in cases {
            guard case .unavailable(let reason) = plan.resolve(for: "home") else {
                Issue.record("Expected a planning failure")
                continue
            }
            #expect(reason == expected)
        }
    }
}
