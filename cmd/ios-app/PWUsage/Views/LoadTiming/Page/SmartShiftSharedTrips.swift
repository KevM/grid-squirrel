import PWUsageCore
import SwiftUI

/// Only the current car page holds this summary. Never merge it with the personal plan or map.
struct SmartShiftSharedTrips: View {
    let coordinator: DashboardCoordinator
    let siteID: String
    let generation: Int
    let revision: Int
    let timeZoneID: String
    @State private var summary: SharedHomeSummary?

    var body: some View {
        // Keep a task host even before there is a card to display.
        ZStack {
            if let summary, !summary.trips.isEmpty {
                TimelineView(.explicit(summary.updateDates(from: .now))) { context in
                    SharedDeparturesCard(trips: Self.upcoming(summary, at: context.date), timeZoneID: timeZoneID)
                }
            }
        }
        .task(id: revision) {
            let result = await Self.load(coordinator, siteID: siteID, generation: generation)
            if !Task.isCancelled { summary = result }
        }
    }

    static func load(_ coordinator: DashboardCoordinator, siteID: String, generation: Int) async -> SharedHomeSummary? {
        guard coordinator.isCurrentEvSession(siteID: siteID, generation: generation),
              let api = coordinator.evCalendarAPI else { return nil }
        // Fail closed. An unavailable summary says nothing about the member's own calendar or forecast.
        let response = try? await api.fetchEvCalendarSubscriptions(siteID: siteID)
        guard !Task.isCancelled, coordinator.isCurrentEvSession(siteID: siteID, generation: generation) else {
            return nil
        }
        return response?.shared
    }

    static func upcoming(_ summary: SharedHomeSummary, at date: Date) -> [SharedHomeSummary.Trip] {
        // The service returns departures in order. Multiple vehicles can leave at the same time.
        summary.trips.filter { ($0.departureDate ?? .distantPast) > date }
    }
}

private struct SharedDeparturesCard: View {
    let trips: [SharedHomeSummary.Trip]
    let timeZoneID: String
    @State private var expanded = false

    var body: some View {
        if let next = trips.first {
            LoadTimingCard {
                if trips.count == 1, next.energy == nil {
                    heading
                    departure(next)
                } else {
                    DisclosureGroup(isExpanded: $expanded) {
                        ForEach(Array(trips.enumerated()), id: \.offset) { index, trip in
                            if index > 0 { Divider() }
                            row(trip)
                        }
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            heading
                            if !expanded { departure(next) }
                        }
                    }
                    .tint(.emphasis)
                }
            }
        }
    }

    private var heading: some View {
        Label("Other members’ trips", systemImage: "person.2")
            .font(.headline)
            .fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(Color.primary)
    }

    private func departure(_ trip: SharedHomeSummary.Trip) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(trip.vehicle).fontWeight(.medium).foregroundStyle(Color.primary)
            if let date = trip.departureDate {
                Text("Leaves \(date, format: .dateTime.month().day().hour().minute())")
                    .environment(\.timeZone, TimeZone(identifier: timeZoneID) ?? .gmt)
                    .foregroundStyle(Color.primary)
            }
        }
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func row(_ trip: SharedHomeSummary.Trip) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack {
                departure(trip).fixedSize()
                Spacer(minLength: 12)
                estimate(trip).fixedSize()
            }
            VStack(alignment: .leading, spacing: 3) {
                departure(trip)
                estimate(trip)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func estimate(_ trip: SharedHomeSummary.Trip) -> some View {
        if let energy = trip.energy {
            Text("About \(energy, format: .number.precision(.fractionLength(0 ... 1))) kWh")
                .font(.subheadline)
        }
    }
}
