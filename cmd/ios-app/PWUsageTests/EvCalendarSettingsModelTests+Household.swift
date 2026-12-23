import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension EvCalendarSettingsModelTests {
    @Test("Household labels stay separate from personal calendars", arguments: [false, true])
    func householdContext(hasPersonalCalendar: Bool) async throws {
        let api = EvCalendarSettingsAPIStub()
        api.subscriptions = hasPersonalCalendar ? [EvCalendarSettingsAPIStub.subscription()] : []
        let model = makeModel(api: api)
        #expect(model.householdIntegrations == nil)
        #expect(!model.showsEmptyState)

        let cases: [(json: String, labels: [String]?)] = [
            (#"{"members":["Member"],"integrations":["Calendar","TRMNL"]}"#, ["Calendar", "TRMNL"]),
            (#"{"members":["One","Two"],"integrations":["Integration token"]}"#, ["Integration token"]),
            (#"{"members":["Member"],"integrations":[]}"#, []),
            (#"{"members":[],"integrations":[]}"#, nil)
        ]
        for example in cases {
            api.shared = try JSONDecoder().decode(SharedHomeSummary.self, from: Data(example.json.utf8))
            await model.load()
            #expect(model.householdIntegrations == example.labels)
            #expect(model.showsEmptyState == !hasPersonalCalendar)
            #expect(model.subscriptions == api.subscriptions)
        }
        api.shared = nil
        await model.load()
        #expect(model.householdIntegrations == nil)
    }
}
