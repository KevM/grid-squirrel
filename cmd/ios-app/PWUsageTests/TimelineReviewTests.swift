#if DEBUG
    import Foundation
    @testable import PWUsage
    import PWUsageCore
    import Testing

    @MainActor
    struct TimelineReviewTests {
        @Test func chargeSourceOnlyBreaksDownMixedEnergy() {
            func source(grid: Double) -> String? {
                EvPlannedChargeSession(
                    startAt: "", endAt: "", deadlineAt: "", wallKwh: 10,
                    fromSocPct: 50, toSocPct: 65, periodName: "Daytime", estimatedCost: 1,
                    baselineCost: 3, estimatedSavings: 2, usesExportCushion: grid < 10,
                    exportCushionKwh: 10 - grid, gridKwh: grid, coveredThroughDate: "2026-12-17").energySource
            }
            #expect(source(grid: 10) == nil)
            #expect(source(grid: 0) == "Uses your export cushion")
            #expect(source(grid: 7) == "7 kWh grid · 3 kWh export cushion")
        }

        @Test func immediateChargeMovesOnlyWithTheRequestClock() {
            let now = SmartShiftPlanFixtures.now
            func plan(_ seconds: Double, savings: Double = 2) -> EvVehicleChargePlan {
                let charge = EvPlannedChargeSession(
                    startAt: now.addingTimeInterval(seconds).ISO8601Format(),
                    endAt: now.addingTimeInterval(seconds + 3600).ISO8601Format(),
                    deadlineAt: now.addingTimeInterval(7200).ISO8601Format(), wallKwh: 10,
                    fromSocPct: 50, toSocPct: 65, periodName: "Daytime", estimatedCost: 1,
                    baselineCost: 3, estimatedSavings: savings, usesExportCushion: true,
                    exportCushionKwh: 10, gridKwh: 0, coveredThroughDate: "2026-12-17")
                return SmartShiftPlanFixtures.plan(charge1: charge)
            }
            let timeline = EvTimeline.demo(plan: plan(2), trips: [], efficiency: 0.9,
                                           zone: .gmt, now: now.addingTimeInterval(2))
            #expect(timeline.matches(plan(0), trips: [], forecastAt: now.ISO8601Format()))
            #expect(!timeline.matches(plan(0, savings: 1), trips: [], forecastAt: now.ISO8601Format()))
            #expect(!timeline.matches(plan(1), trips: [], forecastAt: now.ISO8601Format()))
            #expect(!timeline.matches(plan(-600), trips: [], forecastAt: now.addingTimeInterval(-600).ISO8601Format()))
        }

        @Test func midnightAllowancePrecedesTheCompletedOvernightCharge() throws {
            let now = SmartShiftPlanFixtures.now
            let charge = SmartShiftPlanFixtures.session(startAt: "2026-12-17T22:00:00Z", endAt: "2026-12-18T02:00:00Z")
            let wire = EvTimeline.demo(plan: SmartShiftPlanFixtures.plan(charge1: charge), trips: [],
                                       efficiency: 0.9, zone: .gmt, now: now,
                                       sharedDrive: (now.addingTimeInterval(21599), 1))
            let day = try #require(wire.outlook?.first)
            let rows = day.events.map(ChargeRow.event).sorted { $0.settledAt < $1.settledAt }
            #expect(rows.count == 2)
            #expect(rows.last?.id == "charge-0")
        }

        @Test func retryDependsOnlyOnCalendarAvailabilityEvenWithoutALiveRequest() {
            #expect(LoadTimingView.offersRetry(hasCalendars: true))
            #expect(LoadTimingView.offersRetry(hasCalendars: nil))
            #expect(!LoadTimingView.offersRetry(hasCalendars: false))
        }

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
