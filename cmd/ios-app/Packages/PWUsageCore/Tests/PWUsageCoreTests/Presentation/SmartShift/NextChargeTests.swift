import Foundation
@testable import PWUsageCore
@testable import PWUsagePresentation
import Testing

@MainActor
struct NextChargeTests {
    private func timeline(hour: Int, cost: Double, target: Double = 80, needsStop: Bool = false) -> EvTimeline {
        let charge = EvPlannedChargeSession(
            startAt: TimelineExample.time(0, hour), endAt: TimelineExample.time(0, hour + 2),
            deadlineAt: TimelineExample.time(1, 8), wallKwh: 16, fromSocPct: 60, toSocPct: target,
            periodName: "Off-peak", estimatedCost: cost, baselineCost: 8, estimatedSavings: 8 - cost,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 16, coveredThroughDate: "2026-12-09")
        let plan = EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "Family car", capacityKwh: 80, targetStateOfCharge: 80,
            comfortFloorPct: 20, estimatedSoc: EvVehicleCurrentSoc(
                socPct: 60, source: "manual", confidence: "anchored", recordedAt: TimelineExample.time(0, 6)),
            status: "planned", total10DayWallKwh: 16, coveredDays: 3, dailyTotals: [],
            charge1: charge, needsChargingStop: needsStop)
        return EvTimeline.demo(plan: plan, trips: [], efficiency: 1, zone: .gmt, now: TimelineExample.now)
    }

    private func moveOption(_ timeline: EvTimeline) -> EvChargeOption {
        let edit = EvChargeEdit(sessionKey: "charge-0", gapKey: timeline.sessions.first?.charge.startAt)
        return EvChargeOption(edit: edit, timeline: timeline, partial: false, reason: nil)
    }

    @Test("Skipping uses the least expensive full later window and breaks ties by earliest start")
    func nextWindow() {
        let current = timeline(hour: 14, cost: 1)
        let alternatives = [timeline(hour: 17, cost: 5), timeline(hour: 23, cost: 2), timeline(hour: 20, cost: 2)]
        let options = alternatives.map(moveOption)
        let next = current.nextCharge(for: "charge-0", among: options)
        #expect(next?.charge?.startAt == TimelineExample.time(0, 20))
        #expect(current.nextCharge(for: "charge-1", among: options) == nil)
    }

    @Test("Earlier, overlapping, incomplete, risky and late options never silently drop the charge")
    func noLaterWindow() {
        let current = timeline(hour: 14, cost: 1)
        let alternatives = [timeline(hour: 10, cost: 0), timeline(hour: 15, cost: 0),
                            timeline(hour: 18, cost: 0, target: 70), timeline(hour: 20, cost: 1, needsStop: true),
                            timeline(hour: 31, cost: 0)]
        let options = alternatives.map(moveOption)
        #expect(current.nextCharge(for: "charge-0", among: options) == nil)
    }
}
