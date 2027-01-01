import Foundation
import Observation
import PWUsageCore

/// Documents belong to one editor and site. Equal settings share a rendered
/// page, but an in-progress edit falls back only to that screen's last page.
@MainActor
@Observable
final class TrmnlScreenPreviews {
    private var documents: [TrmnlComponentConfig: String] = [:]
    private var failed: Set<TrmnlComponentConfig> = []
    private var shown: [String: String] = [:]
    @ObservationIgnored private var request: Task<Void, Never>?
    @ObservationIgnored private var revision = 0
    private let delay: Duration
    private let sleep: TrmnlScreensEditorModel.Sleep
    private let render: @MainActor (TrmnlComponentConfig) async throws -> String

    init(
        delay: Duration,
        sleep: @escaping TrmnlScreensEditorModel.Sleep,
        render: @escaping @MainActor (TrmnlComponentConfig) async throws -> String
    ) {
        self.delay = delay
        self.sleep = sleep
        self.render = render
    }

    func state(for screen: TrmnlManagedScreen) -> TrmnlPreviewState {
        let config = screen.componentConfig
        if let document = documents[config] { return .ready(document: document) }
        if failed.contains(config) { return .unavailable }
        return shown[screen.id].map { .ready(document: $0) } ?? .loading
    }

    func reset() {
        cancel()
        documents.removeAll()
        failed.removeAll()
        shown.removeAll()
    }

    func cancel() {
        revision += 1
        request?.cancel()
        request = nil
    }

    @discardableResult
    func show(_ screen: TrmnlManagedScreen, afterEdit: Bool = false) -> Task<Void, Never>? {
        cancel()
        let config = screen.componentConfig
        if let cached = documents[config] {
            shown[screen.id] = cached
            return nil
        }
        let ticket = revision
        request = Task { [weak self, sleep, delay, render] in
            if afterEdit {
                do { try await sleep(delay) } catch { return }
            }
            guard !Task.isCancelled, self?.revision == ticket else { return }
            self?.failed.remove(config)
            do {
                let document = try await render(config)
                guard let self, !Task.isCancelled, revision == ticket else { return }
                documents[config] = document
                shown[screen.id] = document
            } catch {
                guard let self, !Task.isCancelled, revision == ticket else { return }
                failed.insert(config)
            }
        }
        return request
    }

    func forget(_ id: String) {
        shown[id] = nil
    }
}
