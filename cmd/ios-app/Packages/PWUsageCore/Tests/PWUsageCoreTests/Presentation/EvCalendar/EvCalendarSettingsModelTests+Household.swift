import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension EvCalendarSettingsModelTests {
    @Test("Household integrations never populate personal calendars", arguments: [false, true])
    func householdContext(hasPersonalCalendar: Bool) async throws {
        let api = EvCalendarSettingsAPIStub()
        api.subscriptions = hasPersonalCalendar ? [EvCalendarSettingsAPIStub.subscription()] : []
        let model = makeModel(api: api)
        #expect(!model.showsEmptyState)

        let cases = [
            #"{"members":["Member"],"integrations":["Calendar","TRMNL"]}"#,
            #"{"members":["One","Two"],"integrations":["Integration token"]}"#,
            #"{"members":["Member"],"integrations":[]}"#,
            #"{"members":[],"integrations":[]}"#
        ]
        for example in cases {
            api.shared = try JSONDecoder().decode(SharedHomeSummary.self, from: Data(example.utf8))
            await model.load()
            #expect(model.showsEmptyState == !hasPersonalCalendar)
            #expect(model.subscriptions == api.subscriptions)
        }
    }
}
