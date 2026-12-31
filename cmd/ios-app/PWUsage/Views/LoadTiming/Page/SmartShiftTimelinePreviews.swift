#if DEBUG
    import PWUsageCore
    import SwiftUI

    @MainActor
    private enum BusyOutlook {
        static let now = Date(timeIntervalSince1970: 1_796_688_000)
        static let names = [
            ["School drop-off", "Dentist", "Groceries", "Soccer practice"],
            ["Office", "Lunch", "Pharmacy", "School pickup", "Dinner"],
            ["Swim lessons", "Farmers market", "Library", "Piano lesson"]
        ]
        static let usage = [[4, 6, 5, 5], [18, 6, 3, 6, 5], [7, 7, 3, 6]]

        static func time(_ day: Int, _ hour: Int) -> String {
            now.addingTimeInterval(Double(day * 24 + hour) * 3600).ISO8601Format()
        }

        static let trips: [EvTripForecast] = names.enumerated().flatMap { day, titles in
            titles.enumerated().map { index, name in
                let hour = 8 + index * 2
                let id = day * 10 + index
                return EvTripForecast(
                    id: id, subscriptionId: "demo-family", vehicleJobId: "car", eventUidHash: "h\(id)",
                    date: String(time(day, hour).prefix(10)), startAt: time(day, hour), endAt: time(day, hour + 1),
                    displayTitle: name, distanceMiles: nil, estimatedWallKwh: Double(usage[day][index]),
                    chainedFromPrevious: index == 2, excluded: false)
            }
        }

        static func charge(day: Int, from: Double) -> EvPlannedChargeSession {
            EvPlannedChargeSession(
                startAt: time(day, 20), endAt: time(day, 25), deadlineAt: time(day, 32),
                wallKwh: 80 - from, fromSocPct: from, toSocPct: 80, periodName: "Off-peak",
                estimatedCost: 3.25, baselineCost: 7, estimatedSavings: 3.75, usesExportCushion: true,
                exportCushionKwh: 5, gridKwh: 75 - from, coveredThroughDate: String(time(day, 32).prefix(10)))
        }

        static var ready: EvTimelineModel.Ready {
            let plan = EvVehicleChargePlan(
                vehicleJobId: "car", vehicleName: "Family car", capacityKwh: 80, targetStateOfCharge: 80,
                comfortFloorPct: 20, estimatedSoc: EvVehicleCurrentSoc(
                    socPct: 68, source: "manual", confidence: "anchored", recordedAt: time(0, 6)),
                status: "planned", total10DayWallKwh: 81, coveredDays: 3, dailyTotals: [],
                charge1: charge(day: 0, from: 48), charge2: charge(day: 1, from: 42))
            let start = EvTimeline.instant(time(0, 6)) ?? now
            let wire = EvTimeline.demo(plan: plan, trips: trips, efficiency: 0.8, zone: .gmt, now: start)
            let editor = EvTripsModel(api: nil, siteID: "demo", jobID: plan.id, initialTrips: trips,
                                      isCurrent: { true }, onChanged: { _ in })
            let request = EvTimelineModel.Request(site: "demo", account: nil, generation: 1, location: 0,
                                                  forecast: "sample", zone: "GMT", plan: plan, trips: [])
            return .init(request: request, wire: wire, days: wire.outlook ?? [], editor: editor,
                         expiry: .distantFuture, joined: trips)
        }
    }

    #Preview("Busy three days") {
        ScrollViewReader { reader in
            ScrollView {
                SmartShiftTimeline(ready: BusyOutlook.ready, stops: nil,
                                   reveal: { reader.scrollTo($0, anchor: .top) }, openTrips: { _ in })
                    .padding()
            }
            .background(Color(.systemGroupedBackground))
        }
    }
#endif
