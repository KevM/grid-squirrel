import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

struct SmartShiftTimelineTests {
    @Test func oneSelection() {
        var state = SmartShiftTimelineState()
        state.select("trip")
        state.select("charge")
        #expect(state.selected == "charge")
        state.fold("today", keys: ["charge"])
        #expect(state.selected == nil)
        #expect(state.folded.contains("today"))
        state.select("trip")
        state.reconcile(keys: ["new"])
        #expect(state.selected == nil)
    }

    @Test func batteryChanges() {
        let drive = TimelineGauge.Change(before: 68, after: 62)
        #expect(drive.symbol == "arrow.down")
        #expect(drive.spoken == "Down 6 percent")
        let charge = TimelineGauge.Change(before: 62, after: 63.1)
        #expect(charge.symbol == "arrow.up")
        #expect(charge.spoken == "Up 1 percent")
        let steady = TimelineGauge.Change(before: 50, after: 49.9)
        #expect(steady.symbol == "equal")
        #expect(steady.spoken == "No change")
    }

    @Test func gauge() {
        #expect(TimelineGauge.tone(19, floor: 20) == .low)
        #expect(TimelineGauge.tone(20, floor: 20) == .near)
        #expect(TimelineGauge.tone(25, floor: 20) == .near)
        #expect(TimelineGauge.tone(26, floor: 20) == .normal)
        #expect(TimelineGauge.position(0, width: 70) == 5)
        #expect(TimelineGauge.position(25, width: 70) == 20)
        #expect(TimelineGauge.position(120, width: 70) == 65)
    }
}

@MainActor
struct TimelineDaySectionTests {
    @Test func noDrivingIsDistinctFromUnavailableOrOtherDriving() throws {
        let plan = TimelineExample.covered.sample.plan
        let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt,
                                   now: TimelineExample.now.addingTimeInterval(6 * 3600))
        let days = try #require(wire.outlook)
        #expect(TimelineDaySection.hasNoDriving(days))
        #expect(!TimelineDaySection.hasNoDriving([]))
        #expect(!TimelineDaySection.hasNoDriving(TimelineExample.busy.sample.days))
    }

    @Test func todayAndSharedDrivingRemainWithoutEmptyFutureDays() throws {
        let plan = TimelineExample.covered.sample.plan
        let now = TimelineExample.now.addingTimeInterval(6 * 3600)
        let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt, now: now,
                                   sharedDrive: (now.addingTimeInterval(48 * 3600), 6))
        let days = try #require(wire.outlook)
        let visible = TimelineDaySection.visible(days) { $0.events.map(ChargeRow.event) }
        #expect(days.count == 3)
        #expect(!TimelineDaySection.hasNoDriving(days))
        #expect(visible.map(\.id) == [days[0].id, days[2].id])
        #expect(visible.map(\.compact) == [true, true])
        #expect(visible.last?.day.end == 62)
    }

    @Test func chargesAndUndoKeepOtherwiseEmptyDaysExpandable() throws {
        let plan = TimelineExample.busy.sample.plan
        let wire = EvTimeline.demo(plan: plan, trips: [], efficiency: 0.8, zone: .gmt,
                                   now: TimelineExample.now.addingTimeInterval(6 * 3600))
        let days = try #require(wire.outlook)
        let charge = try #require(days.first?.events.first)
        let visible = TimelineDaySection.visible(days) { day in
            day.id == days.last?.id ? [.skipped(charge)] : day.events.map(ChargeRow.event)
        }
        #expect(visible.count == 3)
        #expect(visible.allSatisfy { !$0.compact })
    }
}

@MainActor
struct TimelineGroupingTests {
    @Test func groupedStopsKeepIndependentBatteryPoints() throws {
        let busy = TimelineExample.busy.sample
        let rows = busy.days[0].events.map(ChargeRow.event)
        let groups = TimelineGroup.rows(rows, trips: busy.joined)
        #expect(groups.count == 4)
        #expect(groups[1].id == "trip-1")
        #expect(groups[1].rest.map(\.key) == ["trip-2"])
        let interrupted = TimelineGroup.rows([rows[1], rows[4], rows[2]], trips: busy.joined)
        #expect(interrupted.count == 3)
        #expect(!TimelineGroup.shouldReveal(from: "trip-1", to: "trip-2", in: groups))
        #expect(!TimelineGroup.shouldReveal(from: "trip-2", to: "trip-1", in: groups))
        #expect(TimelineGroup.shouldReveal(from: "trip-2", to: "trip-3", in: groups))
        #expect(TimelineGroup.shouldReveal(from: "trip-1", to: "trip-2", in: interrupted))
    }

    @Test func outlook() throws {
        let busy = TimelineExample.busy.sample
        #expect(busy.days.map(\.end) == [80, 80, 57])
        let rows = busy.days.flatMap(\.events)
        #expect(rows.compactMap(\.tripId).count == 13)
        #expect(rows.filter { $0.endpoint == .stop }.count == 3)
        #expect(rows.filter { $0.kind == .charge }.map(\.beforePct) == [48, 42])
        #expect(busy.wire.points.last?.afterPct == 22)
        #expect(TimelineExample.covered.sample.wire.sessions.isEmpty)
        let shared = TimelineExample.shared.sample
        #expect(shared.days.first?.end == 42)
        let other = try #require(shared.wire.points.first { $0.kind == .other })
        #expect(other.tripId == nil && other.sessionKey == nil)
        let far = TimelineExample.requiresStop.sample
        #expect(far.days.first?.needsStop == true)
        #expect(far.wire.points.first?.afterPct == nil)
        let now = TimelineExample.now.addingTimeInterval(6 * 3600)
        #expect(TimelineExample.stale.sample.expiry < now)
        #expect(busy.expiry > now)
    }
}

@MainActor
struct TimelineChargePresentationTests {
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
        let rows = ChargeRow.ordered(day, zone: .gmt, skipped: [], moves: [])
        #expect(rows.count == 2)
        #expect(rows.last?.id == "charge-0")
    }

    @Test func retryDependsOnlyOnCalendarAvailabilityEvenWithoutALiveRequest() {
        #expect(SmartShiftTimelineState.offersRetry(hasCalendars: true))
        #expect(SmartShiftTimelineState.offersRetry(hasCalendars: nil))
        #expect(!SmartShiftTimelineState.offersRetry(hasCalendars: false))
    }

    @Test("Immediate charges can move until the end, but ordinary past starts stay fixed")
    func adjustmentWindow() throws {
        let wire = TimelineExample.busy.sample.wire
        let point = try #require(wire.points.first { $0.kind == .charge })
        let start = try #require(EvTimeline.instant(point.startAt))
        let end = try #require(point.endAt.flatMap(EvTimeline.instant))
        #expect(point.canAdjust(issuedAt: wire.asOf, now: start.addingTimeInterval(-1)))
        #expect(!point.canAdjust(issuedAt: wire.asOf, now: start))
        #expect(point.canAdjust(issuedAt: point.startAt, now: start.addingTimeInterval(1)))
        #expect(!point.canAdjust(issuedAt: point.startAt, now: end))
        #expect(!point.canAdjust(issuedAt: "invalid", now: start.addingTimeInterval(-1)))
    }

    @Test("Daytime uses the home time zone from eight until six")
    func daylight() throws {
        let zone = try #require(TimeZone(secondsFromGMT: -3600))
        for hour in [8, 9, 18, 19] {
            let charge = SmartShiftPlanFixtures.session(startAt: TimelineExample.time(0, hour))
            #expect(charge.isDaylight(in: zone) == (9 ... 18).contains(hour))
        }
    }

    @Test("Battery warning text uses the same boundaries as the gauge")
    func warnings() {
        #expect(TimelineGauge.tone(19.9, floor: 20).warning == "Below minimum")
        #expect(TimelineGauge.tone(25, floor: 20).warning == "Near minimum")
        #expect(TimelineGauge.tone(25.1, floor: 20).warning.isEmpty)
    }
}
