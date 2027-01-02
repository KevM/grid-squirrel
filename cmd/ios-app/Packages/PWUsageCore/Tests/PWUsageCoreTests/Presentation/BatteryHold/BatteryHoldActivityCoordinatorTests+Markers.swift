import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

extension BatteryHoldActivityCoordinatorTests {
    @Test("A mismatched hold consumes its marker even if an older reply arrives later")
    func replacementConsumesMarker() async throws {
        let coordinator = makeCoordinator()
        _ = try await started(coordinator, hold())
        await coordinator.sessionInvalidated()
        let store = BatteryHoldReturnStore(defaults: defaults)
        let now = start.addingTimeInterval(601)
        let replaced = BatteryHoldResponse(hold: hold(id: 8), notice: nil)
        let original = BatteryHoldResponse(hold: hold(), notice: nil)
        #expect(store.sitesToResume(authorized: ["site-1"], member: "owner", now: now) == ["site-1"])
        #expect(store.consume(replaced, siteID: "site-1", member: "owner", now: now) == nil)
        #expect(store.consume(original, siteID: "site-1", member: "owner", now: now) == nil)
    }

    @Test("A return marker expires at the safety cutoff and contains no raw home or account")
    func markerExpiry() async throws {
        let coordinator = makeCoordinator()
        _ = try await started(coordinator, hold(hours: 1))
        await coordinator.sessionInvalidated()
        let data = try #require(defaults.data(forKey: "pwusage.batteryHoldActivityReturn"))
        let json = try #require(String(data: data, encoding: .utf8))
        #expect(!json.contains("site-1"))
        #expect(!json.contains("owner"))
        let store = BatteryHoldReturnStore(defaults: defaults)
        let expiry = start.addingTimeInterval(3600)
        let sites = store.sitesToResume(authorized: ["site-1"], member: "owner", now: expiry)
        #expect(sites.isEmpty)
        #expect(defaults.data(forKey: "pwusage.batteryHoldActivityReturn") == nil)
    }

    @Test("Corrupt markers cannot resume any activity")
    func corruptMarkers() {
        defaults.set(Data([0xFF]), forKey: "pwusage.batteryHoldActivityReturn")
        let store = BatteryHoldReturnStore(defaults: defaults)
        #expect(store.sitesToResume(authorized: ["site-1"], member: "owner", now: start).isEmpty)
    }

    @Test("Losing access removes even ended activities unless already dismissed")
    func accessPolicy() {
        let visible: [BatteryHoldActivityLifecycle] = [.active, .pending, .stale, .ended]
        for lifecycle in visible {
            #expect(lifecycle.reconciliation(authorized: false) == .remove)
        }
        #expect(BatteryHoldActivityLifecycle.dismissed.reconciliation(authorized: false) == .retire)
        #expect(BatteryHoldActivityLifecycle.pending.reconciliation(authorized: true) == .wait)
        #expect(BatteryHoldActivityLifecycle.stale.reconciliation(authorized: true) == .observe)
        #expect(BatteryHoldActivityLifecycle.ended.reconciliation(authorized: true) == .retire)
    }
}
