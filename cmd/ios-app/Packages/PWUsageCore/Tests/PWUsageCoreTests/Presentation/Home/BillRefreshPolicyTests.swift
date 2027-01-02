import Foundation
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Bill refresh decisions")
struct BillRefreshPolicyTests {
    @Test("Aging forecast inputs shorten the schedule only after the five-minute floor")
    func aging() {
        let start = ContinuousClock.now
        var cadence = EndpointCadence()
        cadence.recordAttempt(at: start)
        let through = Date.now
        let policy = BillRefreshPolicy(cadence: cadence, awaitsFetch: false, forecastEnergyThrough: through)
        let threshold = through.addingTimeInterval(1200)
        #expect(!policy.isDue(trigger: .scheduled, at: start + .seconds(299), requestTime: threshold))
        #expect(policy.isDue(trigger: .scheduled, at: start + .seconds(300), requestTime: threshold))
        #expect(!policy.isDue(trigger: .scheduled, at: start + .seconds(300),
                              requestTime: threshold.addingTimeInterval(-1)))
    }

    @Test("Missing energy uses the normal schedule unless the screen opens or a reading is awaited")
    func cadence() {
        let start = ContinuousClock.now
        var cadence = EndpointCadence()
        cadence.recordAttempt(at: start)
        let policy = BillRefreshPolicy(cadence: cadence, awaitsFetch: false, forecastEnergyThrough: nil)
        #expect(!policy.isDue(trigger: .scheduled, at: start + .seconds(1799), requestTime: .now))
        #expect(policy.isDue(trigger: .scheduled, at: start + .seconds(1800), requestTime: .now))
        #expect(policy.isDue(trigger: .screenAppearance, at: start + .seconds(300), requestTime: .now))
        let waiting = BillRefreshPolicy(cadence: cadence, awaitsFetch: true, forecastEnergyThrough: nil)
        #expect(waiting.isDue(trigger: .scheduled, at: start, requestTime: .now))
    }

    @Test("An overlapping bill is replaced only if history advanced after it started")
    func overlap() {
        let scheduler = DashboardRefreshScheduler()
        let start = scheduler.checkpoint()
        func action() -> BillRefreshPolicy.Action {
            BillRefreshPolicy.afterToday(trigger: .scheduled, scheduler: scheduler, since: start, needsRecovery: true)
        }
        #expect(action() == .request(.automaticRecovery))
        scheduler.start(.bill) {}
        #expect(action() == .join)
        scheduler.historyAdvanced()
        #expect(action() == .reconcile)
        scheduler.beginPull()
        #expect(action() == .yieldToPull)
        scheduler.reset()
    }
}
