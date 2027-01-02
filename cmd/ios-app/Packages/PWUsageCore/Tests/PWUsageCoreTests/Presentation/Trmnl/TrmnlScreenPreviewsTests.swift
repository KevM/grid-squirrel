import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trmnl preview ownership")
struct TrmnlScreenPreviewsTests {
    private func screen(_ id: String, bill: Bool = false) -> TrmnlManagedScreen {
        .init(id: id, name: "Screen 1", componentConfig: .fixture(showEstimatedBill: bill))
    }

    /// A server that can finish even after the caller cancels its task.
    @MainActor
    private final class Renderer {
        var pending: CheckedContinuation<String, any Error>?
        var requests: [TrmnlComponentConfig] = []
        var pause = false

        func render(_ config: TrmnlComponentConfig) async throws -> String {
            requests.append(config)
            if pause {
                pause = false
                return try await withCheckedThrowingContinuation { pending = $0 }
            }
            return config.showEstimatedBill ? "bill" : "power"
        }

        func finish(_ result: Result<String, any Error>) {
            let continuation = pending
            pending = nil
            continuation?.resume(with: result)
        }
    }

    private func make(_ renderer: Renderer) -> TrmnlScreenPreviews {
        TrmnlScreenPreviews(delay: .zero, sleep: { _ in }, render: renderer.render)
    }

    @Test("A cancelled render cannot replace a newer result for the same settings", arguments: [true, false])
    func lateResult(failed: Bool) async throws {
        let renderer = Renderer()
        let previews = make(renderer)
        let page = screen("a")
        renderer.pause = true
        let stale = previews.show(page)
        defer { renderer.finish(.success("cleanup")) }
        try await eventually { renderer.pending != nil }
        await previews.show(page)?.value
        renderer.finish(failed ? .failure(URLError(.timedOut)) : .success("stale"))
        await stale?.value
        #expect(previews.state(for: page) == .ready(document: "power"))
        #expect(renderer.requests.count == 2)
    }

    @Test("A stale response never becomes the fallback for a different edit")
    func lateFallback() async throws {
        let renderer = Renderer()
        let previews = make(renderer)
        renderer.pause = true
        let stale = previews.show(screen("a"))
        defer { renderer.finish(.success("cleanup")) }
        try await eventually { renderer.pending != nil }
        await previews.show(screen("a", bill: true))?.value
        renderer.finish(.success("stale"))
        await stale?.value
        #expect(previews.state(for: screen("a")) == .ready(document: "bill"))
        #expect(previews.state(for: screen("b")) == .loading)
    }

    @Test("A cache hit establishes the next fallback only for the screen that showed it")
    func cacheHit() async {
        let renderer = Renderer()
        let previews = make(renderer)
        await previews.show(screen("a"))?.value
        await previews.show(screen("b"))?.value
        #expect(renderer.requests.count == 1)
        #expect(previews.state(for: screen("b", bill: true)) == .ready(document: "power"))
        #expect(previews.state(for: screen("c", bill: true)) == .loading)
        previews.forget("b")
        #expect(previews.state(for: screen("b", bill: true)) == .loading)
        #expect(previews.state(for: screen("a")) == .ready(document: "power"))
    }

    @Test("Reset drops cached pages and ignores old replies after a reload")
    func reset() async throws {
        let renderer = Renderer()
        let previews = make(renderer)
        await previews.show(screen("a"))?.value
        renderer.pause = true
        let stale = previews.show(screen("b", bill: true))
        defer { renderer.finish(.success("cleanup")) }
        try await eventually { renderer.pending != nil }
        previews.reset()
        renderer.finish(.success("late"))
        await stale?.value
        #expect(previews.state(for: screen("a")) == .loading)
        #expect(previews.state(for: screen("b", bill: true)) == .loading)
    }

    @Test("Retry replaces a failed document without invalidating other configurations")
    func retry() async throws {
        let renderer = Renderer()
        let previews = make(renderer)
        await previews.show(screen("a"))?.value
        renderer.pause = true
        let page = screen("b", bill: true)
        let failed = previews.show(page)
        defer { renderer.finish(.success("cleanup")) }
        try await eventually { renderer.pending != nil }
        renderer.finish(.failure(URLError(.timedOut)))
        await failed?.value
        #expect(previews.state(for: page) == .unavailable)
        #expect(previews.state(for: screen("a")) == .ready(document: "power"))
        await previews.show(page)?.value
        #expect(previews.state(for: page) == .ready(document: "bill"))
    }

    @Test("A deleted page ID cannot change selection after a carousel update")
    func deletedSelection() async {
        let api = TrmnlScreensAPIStub(screens: [screen("a"), screen("b"), screen("c")])
        let editor = TrmnlScreensEditorModel(device: .fixture(), siteID: "site", api: api)
        await editor.load()
        editor.selectScreen(id: "b")
        editor.deleteSelectedScreen()
        editor.selectScreen(id: "a")
        editor.selectScreen(id: "b")
        editor.selectScreen(id: nil)
        #expect(editor.selectedScreenID == "a")
        #expect(await editor.flush())
    }
}
