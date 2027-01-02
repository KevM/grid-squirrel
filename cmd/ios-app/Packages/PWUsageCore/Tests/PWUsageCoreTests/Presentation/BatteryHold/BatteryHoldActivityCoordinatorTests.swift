import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Battery hold Live Activity lifecycle", .serialized, .timeLimit(.minutes(1)))
struct BatteryHoldActivityCoordinatorTests {
    let host = FakeActivityHost()
    let api = FakeActivityAPI()
    let defaults = UserDefaults(suiteName: "activity-tests-\(UUID().uuidString)") ?? .standard
    let start = Date(timeIntervalSinceReferenceDate: 813751200)

    func makeCoordinator(environment: ApnsEnvironment? = .sandbox,
                         signOutTimeout: Duration = .seconds(3),
                         authorized: Bool = true) -> BatteryHoldActivityCoordinator {
        let coordinator = BatteryHoldActivityCoordinator(
            host: host, api: api, apnsEnvironment: environment,
            store: BatteryHoldActivityRegistrationStore(defaults: defaults),
            accessScope: { "test-scope" },
            now: { [start] in start.addingTimeInterval(600) }, sleep: { _ in },
            signOutTimeout: signOutTimeout
        )
        guard authorized else { return coordinator }
        coordinator.sitesAuthorized([MobileSite(id: "site-1", name: "Home", utility: "PGE"),
                                     MobileSite(id: "site-2", name: "Cabin", utility: "PGE")])
        return coordinator
    }

    func hold(id: Int = 7, site: String = "site-1", mode: BatteryHoldMode = .auto,
              checkedAt: TimeInterval? = nil, hours: Double = 8) -> BatteryHold {
        var hold = BatteryHold(id: id, siteID: site, status: .active, mode: mode,
                               originalReserve: 20, targetReserve: 100,
                               createdAt: start, safetyExpiresAt: start.addingTimeInterval(hours * 3600),
                               cancelledObservedReserve: nil)
        if let checkedAt {
            hold.monitoring = .init(phase: .watching, checkedAt: start.addingTimeInterval(checkedAt),
                                    nextCheckAt: start.addingTimeInterval(checkedAt + 900),
                                    sampledAt: nil, estimatedLoadW: nil)
        }
        return hold
    }

    func started(_ coordinator: BatteryHoldActivityCoordinator,
                 _ hold: BatteryHold) async throws -> FakeActivityHandle {
        coordinator.batteryHoldConfirmed(.started(hold), siteID: hold.siteID, timeZone: "America/Los_Angeles")
        try await eventually { host.handles.contains { $0.attributes.holdID == hold.id } }
        return try #require(host.handles.last)
    }

    @Test("A confirmed start requests one token-push activity with the site and hold")
    func startsOnce() async throws {
        let coordinator = makeCoordinator()
        let handle = try await started(coordinator, hold())
        #expect(handle.attributes.siteID == "site-1")
        #expect(handle.attributes.accessScope == "test-scope")
        #expect(handle.attributes.siteName == "Home")
        #expect(handle.attributes.timeZoneIdentifier == "America/Los_Angeles")
        #expect(handle.state == .init(hold: hold()))
        // A duplicate start (already_active, a second tap) reuses the activity.
        coordinator.batteryHoldConfirmed(.started(hold(checkedAt: 300)), siteID: "site-1", timeZone: nil)
        try await eventually { handle.updates.count == 1 }
        #expect(host.handles.count == 1)
        #expect(handle.state.checkedAt == start.addingTimeInterval(300))
        #expect(coordinator.offer(forHoldID: 7) == .showing)
    }

    @Test("Denied or failing Live Activities never throw into the hold")
    func deniedActivities() async throws {
        host.activitiesEnabled = false
        let coordinator = makeCoordinator()
        coordinator.batteryHoldConfirmed(.started(hold()), siteID: "site-1", timeZone: nil)
        try await eventually { coordinator.offer(forHoldID: 7) == .disabled }
        try await staysTrue { host.handles.isEmpty }
        host.activitiesEnabled = true
        host.startError = URLError(.unknown)
        coordinator.batteryHoldConfirmed(.started(hold()), siteID: "site-1", timeZone: nil)
        try await eventually { coordinator.offer(forHoldID: 7) == .available }
        try await staysTrue { host.handles.isEmpty }
    }

    @Test("Each push token is registered with its true environment; rotation re-registers")
    func registersTokens() async throws {
        let coordinator = makeCoordinator(environment: .production)
        let handle = try await started(coordinator, hold())
        handle.emit(token: Data([0xAB, 0x01] + Array(repeating: 0, count: 30)))
        try await eventually { api.registrations.count == 1 }
        let first = try #require(api.registrations.first)
        #expect(first.siteID == "site-1")
        #expect(first.registration.holdId == 7)
        #expect(first.registration.registrationId == handle.attributes.registrationID.uuidString.lowercased())
        #expect(first.registration.pushToken.hasPrefix("ab01"))
        #expect(first.registration.pushToken.count == 64)
        #expect(first.registration.apnsEnvironment == .production)
        // The same token again is not re-sent; a rotated one is.
        handle.emit(token: Data([0xAB, 0x01] + Array(repeating: 0, count: 30)))
        handle.emit(token: Data(repeating: 0xCD, count: 32))
        try await eventually { api.registrations.count == 2 }
        try await staysTrue { api.registrations.count == 2 }
        #expect(api.registrations.last?.registration.pushToken.hasPrefix("cdcd") == true)
    }

    @Test("A build without an APNs environment shows the activity but never registers")
    func noEnvironment() async throws {
        let coordinator = makeCoordinator(environment: nil)
        let handle = try await started(coordinator, hold())
        handle.emit(token: Data(repeating: 1, count: 32))
        try await staysTrue { api.registrations.isEmpty }
    }

    @Test("Temporary registration failures retry; rejections stop")
    func retries() async throws {
        let coordinator = makeCoordinator()
        api.registerErrors = [PWUsageAPIError.recoverableServerError(statusCode: 503), URLError(.timedOut)]
        let handle = try await started(coordinator, hold())
        handle.emit(token: Data(repeating: 1, count: 32))
        try await eventually { api.registerAttempts == 3 }
        #expect(api.registrations.count == 1)

        api.registerErrors = [PWUsageAPIError.requestRejected(statusCode: 429, message: "registration_limit")]
        handle.emit(token: Data(repeating: 2, count: 32))
        try await eventually { api.registerAttempts == 4 }
        try await staysTrue { api.registerAttempts == 4 }
        #expect(handle.lifecycle == .active)
    }

    @Test("Losing site access ends the activity immediately and unregisters it")
    func accessLost() async throws {
        let coordinator = makeCoordinator()
        api.registerErrors = [PWUsageAPIError.requestRejected(statusCode: 403, message: "Unauthorized")]
        let handle = try await started(coordinator, hold())
        handle.emit(token: Data(repeating: 1, count: 32))
        try await eventually { handle.ends.count == 1 }
        #expect(handle.ends.first?.immediately == true)
        try await eventually { api.removals.count == 1 }
        #expect(api.removals.first?.registrationID == handle.attributes.registrationID)
    }
}

@MainActor
final class Flag { var value = false }
