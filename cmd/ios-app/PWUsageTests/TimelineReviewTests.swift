#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import Testing

    @MainActor
    struct TimelineReviewTests {
        private final class Mixed: EvPreviewAPI {
            let blocked: EvChargeOption
            init(blocked: EvChargeOption) { self.blocked = blocked }

            func preview(site _: String, baseline: EvTimeline, focus: String,
                         edits _: [EvChargeEdit]) async throws -> EvChargePreview {
                let move = EvChargeEdit(sessionKey: focus, gapKey: "early")
                return EvChargePreview(sample: baseline, alternatives: [(move, TimelineExample.moved.ready.wire)],
                                       blocked: [blocked])
            }
        }

        @Test func blockedAndPartialMovesAreExplained() async throws {
            let blocked = try JSONDecoder().decode(EvChargeOption.self, from: Data("""
            {"edit":{"sessionKey":"charge-0","gapKey":"g","kind":"move"},"reason":"unavailable"}
            """.utf8))
            #expect(blocked.unavailableReason != nil)
            let model = EvSimulationModel()
            let sample = TimelineExample.busy.ready
            let ready = EvTimelineModel.Ready(request: sample.request, wire: sample.wire, days: sample.days,
                                              editor: sample.editor, expiry: .distantFuture, joined: sample.joined)
            await model.fetch("charge-0", ready: ready, api: Mixed(blocked: blocked), refresh: {})?.value
            #expect(model.moves.map(\.id) == ["early"])
            #expect(model.moveExplanation == blocked.unavailableReason)
            _ = model.beginDrag()
            #expect(model.moveExplanation == blocked.unavailableReason)
            model.use(blocked, ready: ready)
            #expect(model.chosen == nil)
            #expect(EvChargeOption.warning(partial: true, shortfall: true)?.contains("stop") == true)
            #expect(EvChargeOption.warning(partial: false, shortfall: false) == nil)
        }
    }
#endif
