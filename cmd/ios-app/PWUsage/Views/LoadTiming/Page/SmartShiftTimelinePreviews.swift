#if DEBUG
    import PWUsageCore
    import SwiftUI

    @MainActor
    enum TimelineExample: CaseIterable {
        case busy, covered, shared, requiresStop, stale, skipped, moved

        static let now = Date(timeIntervalSince1970: 1_796_688_000)
        static let names = [
            ["School drop-off", "Dentist", "Groceries", "Soccer practice"],
            ["Office", "Lunch", "Pharmacy", "School pickup", "Dinner"],
            ["Swim lessons", "Farmers market", "Library", "Piano lesson"], ["Friday drive"]
        ]
        static let usage = [[4, 6, 5, 5], [18, 6, 3, 6, 5], [7, 7, 3, 6], [35]]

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

        private func charge(day: Int, from: Double) -> EvPlannedChargeSession {
            let hour = self == .moved && day == 0 ? 16 : 20
            let duration = from == 10 ? 7 : 4
            return EvPlannedChargeSession(
                startAt: Self.time(day, hour), endAt: Self.time(day, hour + duration),
                deadlineAt: Self.time(day, 32),
                wallKwh: 80 - from, fromSocPct: from, toSocPct: 80, periodName: hour == 16 ? "Daytime" : "Off-peak",
                estimatedCost: 3.25, baselineCost: 7, estimatedSavings: 3.75, usesExportCushion: true,
                exportCushionKwh: 5, gridKwh: 75 - from, coveredThroughDate: String(Self.time(day, 32).prefix(10)))
        }

        private var events: [EvTripForecast] {
            switch self {
            case .covered, .shared: return Array(Self.trips.prefix(4))
            case .requiresStop:
                return [EvTripForecast(id: 42, subscriptionId: "demo-family", vehicleJobId: "car", eventUidHash: "far",
                                       date: "2026-12-08", startAt: Self.time(0, 8), endAt: Self.time(0, 18),
                                       displayTitle: "Road trip", distanceMiles: nil, estimatedWallKwh: 110,
                                       chainedFromPrevious: false, excluded: false)]
            default: return Self.trips
            }
        }

        var ready: EvTimelineModel.Ready {
            let trips = events
            let shared = self == .shared
            let scheduled = [.busy, .skipped, .moved, .stale].contains(self)
            let initial: Double = self == .requiresStop ? 100 : 68
            let energy = trips.compactMap(\.estimatedWallKwh).reduce(0, +) + (shared ? 6 : 0)
            let totals = Dictionary(grouping: trips, by: \.date).map { date, drives in
                let extra = shared && date == "2026-12-08"
                let total = drives.compactMap(\.estimatedWallKwh).reduce(0, +)
                return EvDailyDrivingTotal(date: date,
                                           totalWallKwh: total + (extra ? 6 : 0),
                                           tripCount: drives.count + (extra ? 1 : 0))
            }.sorted { $0.date < $1.date }
            let plan = EvVehicleChargePlan(
                vehicleJobId: "car", vehicleName: "Family car", capacityKwh: 80, targetStateOfCharge: 80,
                comfortFloorPct: 20, estimatedSoc: EvVehicleCurrentSoc(
                    socPct: initial, source: "manual", confidence: "anchored", recordedAt: Self.time(0, 6)),
                status: scheduled ? "planned" : self == .requiresStop ? "exceeds_capacity" : "covered",
                total10DayWallKwh: energy, coveredDays: 3, dailyTotals: totals,
                charge1: scheduled ? charge(day: 0, from: 48) : nil,
                charge2: scheduled ? charge(day: 1, from: self == .skipped ? 10 : 42) : nil,
                needsChargingStop: self == .requiresStop)
            let start = Self.now.addingTimeInterval(6 * 3600 - (self == .stale ? 600 : 0))
            let wire = EvTimeline.demo(plan: plan, trips: trips, efficiency: 0.8, zone: .gmt, now: start,
                                       sharedDrive: shared ? (start.addingTimeInterval(3600), 6) : nil,
                                       skippingFirst: self == .skipped)
            let editor = EvTripsModel(api: nil, siteID: "demo", jobID: plan.id, initialTrips: trips,
                                      isCurrent: { true }, onChanged: { _ in })
            let request = EvTimelineModel.Request(site: "demo", account: nil, generation: 1, location: 0,
                                                  forecast: "sample", zone: "GMT", plan: plan, trips: [])
            return .init(request: request, wire: wire, days: wire.outlook ?? [], editor: editor,
                         expiry: start.addingTimeInterval(300), joined: trips)
        }
    }

    private struct ExampleTimeline: View {
        let sample: TimelineExample

        var body: some View {
            ScrollViewReader { reader in
                ScrollView {
                    SmartShiftTimeline(ready: sample.ready, stops: nil,
                                       reveal: { reader.scrollTo($0, anchor: .top) }, openTrips: { _ in })
                        .padding()
                }
                .background(Color(.systemGroupedBackground))
            }
        }
    }

    #Preview("Busy three days") { ExampleTimeline(sample: .busy) }
    #Preview("No charge needed") { ExampleTimeline(sample: .covered) }
    #Preview("Shared driving") { ExampleTimeline(sample: .shared) }
    #Preview("Charging stop required") { ExampleTimeline(sample: .requiresStop) }
    #Preview("Skipped charge") { ExampleTimeline(sample: .skipped) }
    #Preview("Earlier charge") { ExampleTimeline(sample: .moved) }
#endif
