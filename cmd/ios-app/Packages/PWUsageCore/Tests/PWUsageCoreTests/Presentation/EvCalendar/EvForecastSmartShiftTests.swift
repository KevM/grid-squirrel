import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct EvForecastSmartShiftTests {
    let now = EvPlanFixtures.date("2026-12-10T02:00:00Z")
    let car = LoadProfile(id: "car-1", name: "EV", kind: .car, energyKwh: 0, durationHours: 0,
                          carSettings: ProfileDraft.newCar().carSettings)

    @Test("Calendar setup precedes efficiency guidance and neither applies to non-car jobs")
    func prompts() {
        let model = EvForecastModel(now: { now })
        #expect(model.prompt(for: car) == nil)
        model.accept(EvPlanFixtures.forecast(hasCalendars: false))
        #expect(model.prompt(for: car) == .invite)
        #expect(model.prompt(for: SmartShiftJobFixtures.pump) == nil)
        model.accept(EvPlanFixtures.forecast())
        #expect(model.prompt(for: car) == .efficiency(ProfileDraft(profile: car)))
    }

    @Test("A just-edited level suppresses the old plan even when it priced the answer")
    func planAfterEdit() throws {
        let model = EvForecastModel(now: { now })
        let forecast = EvPlanFixtures.forecast(withDetectedCharge: true)
        model.accept(forecast)
        let pass = try #require(SmartShiftPass.make(
            job: car, jobs: [car], pricing: SmartShiftJobFixtures.pricing(state: model.state, now: now),
            diagnostics: .init(balanceSourceTime: nil, intervals: nil, context: nil)))
        #expect(pass.priced.plan != nil)
        #expect(model.batteryPlan(for: pass, beforeEdit: nil) == forecast.vehicles.first)
        #expect(model.batteryPlan(for: pass, beforeEdit: forecast.generatedAt) == nil)
        #expect(model.notice(for: pass) == forecast.detectedCharge.map(SmartShiftNotice.detectedCharge))
        model.markIncomplete()
        #expect(model.notice(for: pass) == .outOfDate)
    }
}
