import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing
import UIKit

@MainActor
@Suite("Other members’ departures in Smart Shift")
struct SmartShiftSharedTripsTests {
    private func summary() throws -> SharedHomeSummary {
        try JSONDecoder().decode(SharedHomeSummary.self, from: Data("""
        {"members":["Sam"],"integrations":["Calendar"],"trips":[
          {"departure":"invalid","vehicle":"Skipped"},
          {"departure":"2030-01-01T12:00:00.000Z","vehicle":"Family SUV","energy":7.25},
          {"departure":"2030-01-01T12:00:00.000Z","vehicle":"Commuter"},
          {"departure":"2030-01-02T14:00:00.000Z","vehicle":"Long range electric crossover","energy":12}
        ]}
        """.utf8))
    }

    @Test("Departures expire together, including when one has no estimate")
    func expiry() throws {
        let shared = try summary()
        let first = try #require(shared.trips[1].departureDate)
        let last = try #require(shared.trips.last?.departureDate)
        let before = SmartShiftSharedTrips.upcoming(shared, at: first.addingTimeInterval(-1))
        #expect(before == Array(shared.trips.dropFirst()))
        #expect(SmartShiftSharedTrips.upcoming(shared, at: first) == [shared.trips[3]])
        #expect(SmartShiftSharedTrips.upcoming(shared, at: last).isEmpty)
    }

    @Test("No personal calendar is needed and shared trips never feed the plan or map")
    func separateFromPlan() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.settings.shared = try summary()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        let original = coordinator.evForecastState
        let shared = await SmartShiftSharedTrips.load(
            coordinator, siteID: "home", generation: coordinator.siteGeneration)
        #expect(shared == api.settings.shared)
        #expect(api.settings.calls == [.fetch])
        #expect(coordinator.evTrips.isEmpty)
        #expect(coordinator.evForecastState == original)
        #expect(api.fetchCount == 0)
        #expect(api.mapStopsFetchCount == 0)
    }

    @Test("A previous home or sign-in cannot publish a late summary")
    func sessionChange() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.settings.shared = try summary()
        api.settings.holdFetch = true
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        let generation = coordinator.siteGeneration
        let wrongHome = await SmartShiftSharedTrips.load(coordinator, siteID: "other", generation: generation)
        #expect(wrongHome == nil)
        #expect(api.settings.calls.isEmpty)
        let request = Task { await SmartShiftSharedTrips.load(coordinator, siteID: "home", generation: generation) }
        try await eventually { api.settings.heldFetch != nil }
        coordinator.siteGeneration += 1
        api.settings.releaseFetch()
        #expect(await request.value == nil)
    }

    @Test("An initially empty card starts loading without personal subscriptions")
    func firstAppearance() async throws {
        let api = EvCalendarCoordinatorAPIStub(forecast: EvPlanFixtures.forecast())
        api.settings.shared = try summary()
        let coordinator = DashboardCoordinator(siteID: "home", api: api, timerInterval: nil)
        let card = SmartShiftSharedTrips(
            coordinator: coordinator, siteID: "home", generation: coordinator.siteGeneration,
            revision: 0, timeZoneID: "America/Chicago")
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: VStack { card })
        window.rootViewController = host
        window.isHidden = false
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        host.view.layoutIfNeeded()
        try await eventually { api.settingsFetchCount > 0 }
    }
}
