import Foundation
import PWUsageCore
import Testing
#if SWIFT_PACKAGE
    @testable import PWUsagePresentation
#else
    @testable import PWUsage
#endif

@MainActor
final class FakeActivityHandle: BatteryHoldActivityHandle {
    struct End { let state: BatteryHoldActivityAttributes.ContentState?; let immediately: Bool }
    let id = UUID().uuidString
    let attributes: BatteryHoldActivityAttributes
    var state: BatteryHoldActivityAttributes.ContentState
    var lifecycle: BatteryHoldActivityLifecycle = .active
    var pushToken: Data?
    var updates: [BatteryHoldActivityAttributes.ContentState] = []
    var ends: [End] = []
    // Fan out to every observer, as ActivityKit's sequences do for each caller.
    private var tokenObservers: [AsyncStream<Data>.Continuation] = []
    private var lifecycleObservers: [AsyncStream<BatteryHoldActivityLifecycle>.Continuation] = []

    init(attributes: BatteryHoldActivityAttributes, state: BatteryHoldActivityAttributes.ContentState) {
        self.attributes = attributes
        self.state = state
    }

    func pushTokenUpdates() -> AsyncStream<Data> {
        let (stream, continuation) = AsyncStream<Data>.makeStream()
        tokenObservers.append(continuation)
        return stream
    }
    func lifecycleUpdates() -> AsyncStream<BatteryHoldActivityLifecycle> {
        let (stream, continuation) = AsyncStream<BatteryHoldActivityLifecycle>.makeStream()
        lifecycleObservers.append(continuation)
        return stream
    }
    func update(_ state: BatteryHoldActivityAttributes.ContentState) async {
        self.state = state
        updates.append(state)
    }
    func end(_ state: BatteryHoldActivityAttributes.ContentState?, immediately: Bool) async {
        if let state { self.state = state }
        ends.append(End(state: state, immediately: immediately))
        set(immediately ? .dismissed : .ended)
    }
    func emit(token: Data) {
        pushToken = token
        tokenObservers.forEach { $0.yield(token) }
    }
    func dismiss() { set(.dismissed) }
    private func set(_ value: BatteryHoldActivityLifecycle) {
        lifecycle = value
        lifecycleObservers.forEach { $0.yield(value) }
    }
}

@MainActor
final class FakeActivityHost: BatteryHoldActivityHost {
    var activitiesEnabled = true
    var startError: (any Error)?
    var handles: [FakeActivityHandle] = []

    func activities() -> [any BatteryHoldActivityHandle] { handles }
    func start(attributes: BatteryHoldActivityAttributes,
               state: BatteryHoldActivityAttributes.ContentState) throws -> any BatteryHoldActivityHandle {
        if let startError { throw startError }
        let handle = FakeActivityHandle(attributes: attributes, state: state)
        handles.append(handle)
        return handle
    }
}

@MainActor
final class FakeActivityAPI: BatteryHoldActivityAPI {
    var activityAccount: String? = "owner"
    struct Registered { let siteID: String; let registration: BatteryHoldActivityRegistration }
    struct Removed { let registrationID: UUID }
    var registrations: [Registered] = []
    /// Completed calls in order.
    var events: [String] = []
    var removals: [Removed] = []
    var registerAttempts = 0
    var registerErrors: [any Error] = []
    var holdResponses: [String: BatteryHoldResponse] = [:]
    var pauseRegistration = false
    private(set) var isPaused = false
    private(set) var cancelledRegistrations = 0
    var pauseFetch = false
    private(set) var isFetchPaused = false

    func fetchBatteryHold(siteID: String) async throws -> BatteryHoldResponse {
        // The answer as of when the read began, as a real request would have it.
        let response = holdResponses[siteID]
        if pauseFetch {
            pauseFetch = false
            isFetchPaused = true
            while isFetchPaused { try await Task.sleep(for: .milliseconds(2)) }
        }
        guard let response else { throw URLError(.notConnectedToInternet) }
        return response
    }
    func registerBatteryHoldActivity(siteID: String, registration: BatteryHoldActivityRegistration) async throws {
        registerAttempts += 1
        if pauseRegistration {
            pauseRegistration = false
            isPaused = true
            // Like URLSession, a paused request gives up when its task is cancelled.
            do {
                while isPaused { try await Task.sleep(for: .milliseconds(2)) }
            } catch {
                cancelledRegistrations += 1
                throw error
            }
        }
        if !registerErrors.isEmpty { throw registerErrors.removeFirst() }
        registrations.append(.init(siteID: siteID, registration: registration))
        events.append("register")
    }
    func unregisterBatteryHoldActivity(siteID: String, registrationID: UUID) async throws {
        removals.append(.init(registrationID: registrationID))
        events.append("remove")
    }
    func resume() { isPaused = false }
    func resumeFetch() { isFetchPaused = false }
}
