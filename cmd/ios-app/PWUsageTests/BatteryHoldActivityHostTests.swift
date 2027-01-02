@testable import PWUsage
import Testing

@MainActor
struct BatteryHoldActivityHostTests {
    @Test("ActivityKit's states map to the coordinator's lifecycle; iOS 26's pending is not live")
    func lifecycleMapping() {
        #expect(ActivityKitBatteryHoldHandle.lifecycle(.active) == .active)
        #expect(ActivityKitBatteryHoldHandle.lifecycle(.stale) == .stale)
        #expect(ActivityKitBatteryHoldHandle.lifecycle(.ended) == .ended)
        #expect(ActivityKitBatteryHoldHandle.lifecycle(.dismissed) == .dismissed)
        if #available(iOS 26, *) {
            #expect(ActivityKitBatteryHoldHandle.lifecycle(.pending) == .pending)
        }
    }
}
