import Foundation
import PWUsageCore
@testable import PWUsagePresentation

/// API calls run off the main actor and can overlap, so the recorded state sits behind a lock.
final class TrmnlSettingsAPIStub: MobileTrmnlAPI, @unchecked Sendable {
    struct PreviewRequest: Equatable {
        let siteID: String
        let screen: TrmnlComponentConfig?
    }

    enum Request: Hashable {
        case devices
        case screens
        case preview
        case save
    }

    private var paused: Set<Request> = []
    private var waiting: [Request: CheckedContinuation<Void, Never>] = [:]
    private var written: [TrmnlDevice] = []
    private var requestedScreens: [String] = []
    private let lock = NSLock()
    private var storedDevices: Result<[TrmnlDevice], any Error>
    private var storedPreviewRequests: [PreviewRequest] = []

    init(devices: Result<[TrmnlDevice], any Error>) {
        storedDevices = devices
    }

    var devices: Result<[TrmnlDevice], any Error> {
        get { lock.withLock { storedDevices } }
        set { lock.withLock { storedDevices = newValue } }
    }

    var previewRequests: [PreviewRequest] { lock.withLock { storedPreviewRequests } }

    var writes: [TrmnlDevice] { lock.withLock { written } }
    var loads: [String] { lock.withLock { requestedScreens } }

    func pauseNext(_ request: Request) {
        _ = lock.withLock { paused.insert(request) }
    }

    func isWaiting(_ request: Request) -> Bool {
        lock.withLock { waiting[request] != nil }
    }

    func resume(_ request: Request) {
        let continuation = lock.withLock { waiting.removeValue(forKey: request) }
        continuation?.resume()
    }

    /// Capture the response before suspension to model a late server reply.
    private func waitIfNeeded(_ request: Request) async {
        guard lock.withLock({ paused.remove(request) != nil }) else { return }
        await withCheckedContinuation { continuation in
            lock.withLock { waiting[request] = continuation }
        }
    }

    func fetchTrmnlDevices(siteID _: String) async throws -> [TrmnlDevice] {
        let response = devices
        await waitIfNeeded(.devices)
        return try response.get()
    }

    func fetchTrmnlPreview(siteID: String, screen: TrmnlComponentConfig?) async throws -> String {
        lock.withLock { storedPreviewRequests.append(PreviewRequest(siteID: siteID, screen: screen)) }
        await waitIfNeeded(.preview)
        return "<doc/>"
    }

    func fetchTrmnlScreens(uuid: String) async throws -> [TrmnlManagedScreen] {
        lock.withLock { requestedScreens.append(uuid) }
        try Task.checkCancellation()
        await waitIfNeeded(.screens)
        return [TrmnlManagedScreen(id: "a", name: "Screen 1", componentConfig: .fixture())]
    }

    func saveTrmnlScreens(_: [TrmnlManagedScreen], for device: TrmnlDevice, siteID _: String) async throws {
        lock.withLock { written.append(device) }
        await waitIfNeeded(.save)
        _ = try devices.get()
    }
}
