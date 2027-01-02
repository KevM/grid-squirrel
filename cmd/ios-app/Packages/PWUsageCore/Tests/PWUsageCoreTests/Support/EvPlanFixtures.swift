import Foundation
import PWUsageCore

enum EvPlanFixtures {
    static func date(_ iso: String) -> Date {
        guard let parsed = ISO8601DateFormatter().date(from: iso) else { preconditionFailure(iso) }
        return parsed
    }

    static let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-1")

    static func plan(jobID: String, chargeEndAt: String? = nil) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: jobID, vehicleName: "Car \(jobID)", capacityKwh: 75,
            targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 40, source: "manual", confidence: "anchored", recordedAt: "2026-12-10T01:00:00Z"
            ),
            status: chargeEndAt == nil ? "covered" : "charge_planned", total10DayWallKwh: 31, coveredDays: 10,
            dailyTotals: [EvDailyDrivingTotal(date: "2026-12-11", totalWallKwh: 18, tripCount: 1)],
            charge1: chargeEndAt.map {
                EvPlannedChargeSession(
                    startAt: "2026-12-10T05:00:00Z", endAt: $0, deadlineAt: $0, wallKwh: 28,
                    fromSocPct: 40, toSocPct: 80, periodName: "Super Off-Peak",
                    estimatedCost: 2.5, baselineCost: 5, estimatedSavings: 2.5,
                    usesExportCushion: false, exportCushionKwh: 0, gridKwh: 28, coveredThroughDate: "2026-12-19"
                )
            }
        )
    }

    static func forecast(
        siteID: String = "site-1", hasCalendars: Bool = true, generatedAt: String = "2026-12-10T01:00:00Z",
        vehicles: [EvVehicleChargePlan]? = nil, withDetectedCharge: Bool = false, syncStatus: String? = nil,
        hasStaleTripEstimates: Bool? = nil, subscriptions: [EvCalendarSubscription] = []
    ) -> EvCalendarForecast {
        EvCalendarForecast(
            siteId: siteID, timeZone: "UTC", currencyCode: "USD", hasCalendars: hasCalendars,
            subscriptions: subscriptions, syncStatus: syncStatus, hasStaleTripEstimates: hasStaleTripEstimates,
            detectedCharge: withDetectedCharge ? EvDetectedChargePrompt(
                vehicleJobId: "car-1", vehicleName: "Car", addedWallKwh: 12,
                estimatedSocPct: 70, chargeEndedAt: "2026-12-10T01:00:00Z", candidates: []
            ) : nil,
            vehicles: vehicles ?? [plan(jobID: "car-1", chargeEndAt: "2099-01-01T06:00:00Z")],
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: true, totalPlannedWallKwh: 28, totalEstimatedCost: 2.5,
                totalExportCushionKwh: 0, totalGridKwh: 28, currencyCode: "USD"
            ),
            generatedAt: generatedAt
        )
    }

    static func trip(_ hash: String, job: String = "car-1") -> EvTripForecast {
        EvTripForecast(
            id: 1, subscriptionId: "sub-1", vehicleJobId: job, eventUidHash: hash,
            date: "2026-12-11", startAt: "2026-12-11T15:00:00Z", endAt: "2026-12-11T16:00:00Z",
            displayTitle: "Secret meeting \(hash)", distanceMiles: 12.5, estimatedWallKwh: 4.2,
            chainedFromPrevious: false, excluded: false, skipReason: nil
        )
    }

    static func trip(
        _ hash: String, id: Int, day: String = "2026-12-11", hour: Int = 15, job: String = "car-1",
        excluded: Bool = false, skip: String? = nil, chained: Bool = false
    ) -> EvTripForecast {
        let time = String(format: "%02d", hour)
        return EvTripForecast(
            id: id, subscriptionId: "sub-1", vehicleJobId: job, eventUidHash: hash, date: day,
            startAt: "\(day)T\(time):00:00Z", endAt: "\(day)T\(time):59:00Z", displayTitle: "Trip \(hash)",
            distanceMiles: 8, estimatedWallKwh: 2, chainedFromPrevious: chained, excluded: excluded, skipReason: skip)
    }
}
