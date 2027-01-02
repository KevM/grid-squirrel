import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension EvCalendarSettingsModelTests {
    @Test("A color edit is sent to the server and survives a reload")
    func calendarColor() async throws {
        let sub = EvCalendarSettingsAPIStub.subscription()
        let api = EvCalendarSettingsAPIStub()
        api.subscriptions = [sub]
        let model = makeModel(api: api)
        await model.load()
        var fields = EvCalendarFields(sub)
        fields.color = .gold
        let encoded = try JSONEncoder().encode(fields)
        let body = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(body["color"] as? String == "gold")
        await model.update(sub.id, to: fields)
        await model.load()
        #expect(model.subscriptions.first?.color == "gold")
    }
}
