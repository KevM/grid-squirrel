import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

/// The editor's API calls run off the main actor, and a preview or save can still be on its way when
/// the next one starts, so every field sits behind a lock. Unguarded appends from two calls at once
/// crashed the test host on CI.
final class TrmnlScreensAPIStub: MobileTrmnlAPI, @unchecked Sendable {
    struct Saved {
        let screens: [TrmnlManagedScreen]
        let device: TrmnlDevice
        let siteID: String
    }

    private struct State {
        var screens: [TrmnlManagedScreen]
        var screensFailure: (any Error)?
        var saveFailure: (any Error)?
        var previewFailures: [TrmnlComponentConfig] = []
        var previewRequests: [TrmnlComponentConfig] = []
        var pauseNextSave = false
        var saveGate: CheckedContinuation<Void, Never>?
        var saves: [Saved] = []
    }

    private let lock = NSLock()
    private var state: State

    init(screens: [TrmnlManagedScreen]) { state = State(screens: screens) }

    var screensFailure: (any Error)? {
        get { lock.withLock { state.screensFailure } }
        set { lock.withLock { state.screensFailure = newValue } }
    }

    var saveFailure: (any Error)? {
        get { lock.withLock { state.saveFailure } }
        set { lock.withLock { state.saveFailure = newValue } }
    }

    var previewFailures: [TrmnlComponentConfig] {
        get { lock.withLock { state.previewFailures } }
        set { lock.withLock { state.previewFailures = newValue } }
    }

    var pauseNextSave: Bool {
        get { lock.withLock { state.pauseNextSave } }
        set { lock.withLock { state.pauseNextSave = newValue } }
    }

    var isSavePaused: Bool { lock.withLock { state.saveGate != nil } }
    var previewRequests: [TrmnlComponentConfig] { lock.withLock { state.previewRequests } }
    var saves: [Saved] { lock.withLock { state.saves } }

    func resumeSave() {
        let gate = lock.withLock { () -> CheckedContinuation<Void, Never>? in
            let current = state.saveGate
            state.saveGate = nil
            return current
        }
        gate?.resume()
    }

    func fetchTrmnlDevices(siteID _: String) async throws -> [TrmnlDevice] { [] }

    func fetchTrmnlPreview(siteID _: String, screen: TrmnlComponentConfig?) async throws -> String {
        guard let screen else { return "<doc/>" }
        let fails = lock.withLock {
            state.previewRequests.append(screen)
            return state.previewFailures.contains(screen)
        }
        if fails { throw URLError(.timedOut) }
        return "<doc/>"
    }

    func fetchTrmnlScreens(uuid _: String) async throws -> [TrmnlManagedScreen] {
        let (screens, failure) = lock.withLock { (state.screens, state.screensFailure) }
        if let failure { throw failure }
        return screens
    }

    func saveTrmnlScreens(_ screens: [TrmnlManagedScreen], for device: TrmnlDevice, siteID: String) async throws {
        let shouldPause = lock.withLock { () -> Bool in
            let pause = state.pauseNextSave
            state.pauseNextSave = false
            return pause
        }
        if shouldPause {
            await withCheckedContinuation { continuation in
                lock.withLock { state.saveGate = continuation }
            }
        }
        try lock.withLock {
            if let failure = state.saveFailure { throw failure }
            state.saves.append(Saved(screens: screens, device: device, siteID: siteID))
        }
    }
}
