import Foundation
@testable import PWUsagePresentation
import Testing

@MainActor
@Suite("Trmnl preview transitions")
struct TrmnlPreviewPresentationTests {
    @Test("Opening and closing twice restores the original orientation once", arguments: [true, false])
    func repeated(portrait: Bool) async {
        var entries = 0
        var waits = 0
        var restores: [Bool] = []
        let presentation = TrmnlPreviewPresentation(enter: {
            entries += 1
            return portrait
        }, settle: { waits += 1 }, restore: { restores.append($0) })
        await presentation.open()
        await presentation.open()
        #expect(presentation.phase == .visible)
        #expect(entries == 1)
        #expect(waits == (portrait ? 1 : 0))
        #expect(await presentation.close())
        #expect(await presentation.close() == false)
        #expect(restores == [portrait])
        #expect(presentation.phase == .closed)
    }

    @Test("Dismissal before the appearance task keeps the phone still")
    func dismissedBeforeOpen() async {
        let presentation = TrmnlPreviewPresentation(enter: {
            Issue.record("Unexpected rotation")
            return true
        }, settle: {}, restore: { _ in Issue.record("Unexpected restoration") })
        #expect(await presentation.close())
        await presentation.open()
        #expect(presentation.phase == .closed)
    }

    @Test("The end of an interrupted turn cannot reopen the cover")
    func interrupted() async throws {
        let clock = ManualSleeper()
        let duration = Duration.seconds(2)
        var restored = false
        let presentation = TrmnlPreviewPresentation(enter: { true }, settle: {
            try? await clock.sleep(duration)
        }, restore: { restored = $0 })
        let open = Task { await presentation.open() }
        defer { clock.finish(duration) }
        try await eventually { clock.waitingCount(for: duration) == 1 }
        #expect(await presentation.close())
        clock.finish(duration)
        await open.value
        #expect(restored)
        #expect(presentation.phase == .closed)
    }

    @Test("Only one close owns an in-progress restoration")
    func simultaneousClose() async throws {
        let clock = ManualSleeper()
        let duration = Duration.seconds(2)
        let presentation = TrmnlPreviewPresentation(enter: { true }, settle: {}, restore: { _ in
            try? await clock.sleep(duration)
        })
        await presentation.open()
        let first = Task { await presentation.close() }
        defer { clock.finish(duration) }
        try await eventually { clock.waitingCount(for: duration) == 1 }
        #expect(presentation.phase == .closing)
        #expect(await presentation.close() == false)
        clock.finish(duration)
        #expect(await first.value)
        #expect(presentation.phase == .closed)
    }
}
