import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension BatteryHoldActivityCoordinatorTests {
    @Test("Only a visible activity returns after the same account and hold are verified")
    func resumeAfterSignIn() async throws {
        let coordinator = makeCoordinator()
        let original = try await started(coordinator, hold())
        let dismissed = try await started(coordinator, hold(id: 9, site: "site-2"))
        dismissed.dismiss()
        await coordinator.signOut()
        #expect(original.lifecycle == .dismissed)
        api.holdResponses["site-1"] = .init(hold: hold(), notice: nil)
        api.holdResponses["site-2"] = .init(hold: hold(id: 9, site: "site-2"), notice: nil)
        let next = makeCoordinator()
        await next.reconcile()
        let restored = try #require(host.handles.last)
        #expect(host.handles.count == 3)
        #expect(restored.attributes.holdID == 7)
        #expect(restored.attributes.timeZoneIdentifier == original.attributes.timeZoneIdentifier)
        #expect(restored.attributes.registrationID != original.attributes.registrationID)
        #expect(restored.lifecycle == .active)
        restored.dismiss()
        await next.reconcile()
        #expect(host.handles.count == 3)
    }

    @Test("A different member, removed site, expired or replaced hold cannot inherit an activity",
          arguments: ["member", "removed", "expired", "replaced", "stopped"])
    func skipReturn(reason: String) async throws {
        let coordinator = makeCoordinator()
        _ = try await started(coordinator, hold(hours: reason == "expired" ? 0.1 : 8))
        await coordinator.signOut()
        if reason == "member" { api.activityAccount = "someone-else" }
        let current = reason == "stopped" ? nil : hold(id: reason == "replaced" ? 8 : 7)
        api.holdResponses["site-1"] = .init(hold: current, notice: nil)
        coordinator.sitesAuthorized(reason == "removed" ? [] : [MobileSite(id: "site-1", name: "Home", utility: "")])
        await coordinator.reconcile()
        #expect(host.handles.count == 1)
    }

    @Test("A delayed restoration read cannot restart an activity after another sign-out")
    func staleReturn() async throws {
        let coordinator = makeCoordinator()
        _ = try await started(coordinator, hold())
        await coordinator.signOut()
        api.holdResponses["site-1"] = .init(hold: hold(), notice: nil)
        api.pauseFetch = true
        defer { api.resumeFetch() }
        coordinator.sitesAuthorized([MobileSite(id: "site-1", name: "Home", utility: "")])
        try await eventually { api.isFetchPaused }
        await coordinator.signOut()
        api.resumeFetch()
        try await eventually { !coordinator.isReconciling }
        #expect(host.handles.count == 1)
    }
}
