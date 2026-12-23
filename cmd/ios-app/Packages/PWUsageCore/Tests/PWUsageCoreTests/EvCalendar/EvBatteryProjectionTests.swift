import Foundation
@testable import PWUsageCore
import Testing

@Suite("Household battery projection")
struct EvBatteryProjectionTests {
    private func plan(charging: Bool = true, extra: Double = 0, day: String = "08") -> EvVehicleChargePlan {
        let session = EvPlannedChargeSession(
            startAt: "2026-03-\(day)T05:00:00Z", endAt: "2026-03-\(day)T07:00:00Z",
            deadlineAt: "", wallKwh: 20, fromSocPct: 30, toSocPct: 50,
            periodName: "", estimatedCost: 0, baselineCost: 0, estimatedSavings: 0,
            usesExportCushion: false, exportCushionKwh: 0, gridKwh: 20, coveredThroughDate: "")
        return EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "SUV", capacityKwh: 90, targetStateOfCharge: 80,
            comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(socPct: 40, source: "manual", confidence: "", recordedAt: ""),
            status: charging ? "planned" : "covered", total10DayWallKwh: 30 + extra, coveredDays: 2,
            dailyTotals: [
                EvDailyDrivingTotal(date: "2026-03-07", totalWallKwh: 10, tripCount: 2),
                EvDailyDrivingTotal(date: "2026-03-09", totalWallKwh: 20, tripCount: 1)
            ], charge1: charging ? session : nil)
    }

    private func projection(_ plan: EvVehicleChargePlan) throws -> EvBatteryProjection {
        let now = try Date("2026-03-08T01:00:00Z", strategy: .iso8601)
        return try #require(EvBatteryProjection(
            plan: plan, efficiency: 0.9, now: now, timeZoneID: "America/Chicago"))
    }

    @Test("Yesterday’s forecast is hidden before a future charge and during an overnight charge")
    func staleProjection() throws {
        let now = try Date("2026-03-08T06:30:00Z", strategy: .iso8601)
        for day in ["08", "10"] {
            #expect(EvBatteryProjection(plan: plan(day: day), efficiency: 0.9,
                                        now: now, timeZoneID: "America/Chicago") == nil)
        }
    }

    @Test("Each day's demand counts once and an overnight charge spans two local days across spring forward")
    func overnight() throws {
        let chart = try projection(plan())
        #expect(chart.current == 40)
        #expect(chart.days.map(\.planned) == [40, 50, 30, 30, 30, 30, 30])
        #expect(chart.days.map(\.withoutCharging) == [30, 30, 10, 10, 10, 10, 10])
        #expect(chart.days.filter(\.charging).count == 2)
        #expect(chart.days[2].date.timeIntervalSince(chart.days[1].date) == 23 * 3600)
    }

    @Test("A third home charge counts once and keeps the remaining days above the minimum")
    func laterSessions() throws {
        let first = try #require(plan().charge1)
        func session(_ day: String) -> EvPlannedChargeSession {
            EvPlannedChargeSession(
                startAt: "2026-03-\(day)T12:00:00Z", endAt: "2026-03-\(day)T14:00:00Z",
                deadlineAt: "", wallKwh: 20, fromSocPct: 20, toSocPct: 40,
                periodName: "", estimatedCost: 0, baselineCost: 0, estimatedSavings: 0,
                usesExportCushion: false, exportCushionKwh: 0, gridKwh: 20, coveredThroughDate: "")
        }
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "SUV", capacityKwh: 90, targetStateOfCharge: 80,
            comfortFloorPct: 20, estimatedSoc: plan().estimatedSoc, status: "planned",
            total10DayWallKwh: 80, coveredDays: 1,
            dailyTotals: ["08", "09", "10", "11"].map {
                EvDailyDrivingTotal(date: "2026-03-\($0)", totalWallKwh: 20, tripCount: 1)
            }, charge1: first, charge2: session("09"), additionalCharges: [session("10")])
        let decoded = try JSONDecoder().decode(EvVehicleChargePlan.self, from: JSONEncoder().encode(vehicle))
        let chart = try projection(decoded)
        #expect(chart.windows.count == 3)
        #expect(chart.days.map(\.planned) == [50, 40, 40, 40, 20, 20, 20])
        #expect(chart.days.last?.withoutCharging == 0)
    }

    @Test("Rounded daily energy suppresses only the rounding-sized shortfall")
    func floorWarning() throws {
        let vehicle = EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "SUV", capacityKwh: 90, targetStateOfCharge: 80,
            comfortFloorPct: 20, estimatedSoc: plan().estimatedSoc, status: "planned",
            total10DayWallKwh: 41.1, coveredDays: 2,
            dailyTotals: [
                EvDailyDrivingTotal(date: "2026-03-07", totalWallKwh: 20, tripCount: 1),
                EvDailyDrivingTotal(date: "2026-03-08", totalWallKwh: 20.1, tripCount: 1),
                EvDailyDrivingTotal(date: "2026-03-09", totalWallKwh: 1, tripCount: 1)
            ], charge1: plan().charge1)
        let chart = try projection(vehicle)
        #expect(chart.days[1].planned < chart.floor)
        #expect(chart.firstLowDay?.date == chart.days[2].date)
        #expect(chart.firstLowDayWithoutCharging?.date == chart.days[1].date)
    }

    @Test("Undated demand is reserved once without inventing a departure")
    func reserved() throws {
        let chart = try projection(plan(charging: false, extra: 15))
        #expect(chart.days.map(\.planned) == [15, 15, 0, 0, 0, 0, 0])
        #expect(chart.days.allSatisfy { $0.planned == $0.withoutCharging })
        #expect(chart.windows.isEmpty)
    }
}
