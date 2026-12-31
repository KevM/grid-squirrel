import PWUsageCore
import SwiftUI

/// Every trip of the car by day: what the person taps to look at it on the map, and what they can change. It
/// fills the sheet over the map, or the left panel in two columns, or the whole screen when there is no map.
struct EvTripsList: View {
    let model: EvTripsModel
    let timeZoneID: String
    /// Why there is no map, when trips exist but none has a place to show.
    var noMapNote: String?
    /// False with no map: tapping a trip or a day then has nothing to show, so they are plain rows.
    var selectsOnMap = true
    var stops: [EvTransientMapStop] = []

    var browsing: TripListSelection?

    private var days: [EvTripDay] {
        guard let browsing else { return model.days }
        return browsing.week.dates.compactMap { date in
            let trips = browsing.week.listTrips.filter { $0.date == date }
            return trips.isEmpty ? nil : EvTripDay(date: date, groups: EvTripGroup.group(trips))
        }
    }

    @Environment(\.verifyHomeRefresh) var verifyHomeRefresh
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// The trip the person is asked to confirm ignoring the place of.
    @State private var ignoring: EvTripForecast?

    var body: some View {
        content
            .alert("Ignore this place?", isPresented: isAsking, presenting: ignoring) { trip in
                Button("Ignore Place", role: .destructive) { model.ignorePlace(trip) }
                Button("Cancel", role: .cancel) {}
            } message: { trip in
                Text("Trips at \(trip.displayTitle) will be left out of your plan. "
                    + "You can bring the place back in EV Calendars.")
            }
    }

    private var isAsking: Binding<Bool> {
        Binding(get: { ignoring != nil }, set: { if !$0 { ignoring = nil } })
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView("Loading upcoming trips")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed(let message):
            ContentUnavailableView {
                Label("Couldn't Load Trips", systemImage: "exclamationmark.triangle")
            } description: {
                Text(message)
            } actions: {
                Button("Try Again") {
                    Task {
                        if let verifyHomeRefresh, !(await verifyHomeRefresh()) { return }
                        await model.reload()
                    }
                }
                .frame(minHeight: 44)
            }
        case .ready where days.isEmpty && browsing != nil && model.mutationError == nil && model.undoTitle == nil:
            ContentUnavailableView("No upcoming trips", systemImage: "car")
        case .ready where browsing == nil && model.days.isEmpty:
            ContentUnavailableView(
                "No Upcoming Trips", systemImage: "car",
                description: Text("No trips for this car in the next 10 days."))
        case .ready:
            list
        }
    }

    private var list: some View {
        ScrollViewReader { proxy in
            rows.onAppear {
                if let key = browsing?.key ?? model.focusedRowKey { proxy.scrollTo(key, anchor: .center) }
            }
        }
    }

    private var rows: some View {
        List {
            if let title = model.undoTitle {
                Button("Undo change to " + title) { model.undoChange() }
            }
            if let error = model.mutationError {
                Text(error).font(.footnote).foregroundStyle(.red)
            }
            if let noMapNote {
                Label(noMapNote, systemImage: "map").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(days) { day in
                Section {
                    ForEach(day.groups) { group in groupRows(group) }
                } header: {
                    if browsing?.day == nil { dayHeader(day) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
    }

    // MARK: - Days

    @ViewBuilder private func dayHeader(_ day: EvTripDay) -> some View {
        let isSelected = browsing.map { $0.day == day.date } ?? (selectsOnMap && model.focus == .day(day.date))
        let title = EvCalendarDateFormatting.coveredThrough(day.date, locale: .current) ?? day.date
        if selectsOnMap {
            Button {
                if let browsing { browsing.selectDay(day.date) } else { model.tapDay(day.date) }
            } label: {
                HStack {
                    Text(title).font(.subheadline.weight(.semibold))
                    Spacer(minLength: 8)
                    Image(systemName: isSelected ? "scope" : "viewfinder")
                        .accessibilityHidden(true)
                }
                .foregroundStyle(isSelected ? Color.emphasis : .primary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .textCase(nil)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
            .accessibilityHint("Shows this day's trips on the map")
        } else {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .textCase(nil)
                .accessibilityAddTraits(.isHeader)
        }
    }

    // MARK: - Rows

    @ViewBuilder private func groupRows(_ group: EvTripGroup) -> some View {
        if group.trips.count > 1 {
            combinedHeader(group)
            ForEach(Array(group.trips.enumerated()), id: \.element.stableKey) { index, trip in
                row(trip, connector: (isFirst: index == 0, isLast: index == group.trips.count - 1))
            }
        } else if let trip = group.trips.first {
            row(trip, connector: nil)
        }
    }

    private func combinedHeader(_ group: EvTripGroup) -> some View {
        // At accessibility sizes the totals go under the title; side by side they'd wrap a word at a time.
        let arrangement = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: 6))
        return arrangement {
            Label(
                "Combined · \(group.trips.count) stops",
                systemImage: "point.topleft.down.to.point.bottomright.curvepath.fill")
                .font(.caption.weight(.semibold))
            if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 8) }
            Text(group.totalsLabel)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .foregroundStyle(Color.emphasis)
        .accessibilityElement(children: .combine)
    }

    private func tripLabel(_ trip: EvTripForecast, connector: (isFirst: Bool, isLast: Bool)?,
                           isSelected: Bool) -> some View {
        let isPlanned = model.isPlanned(trip)
        return HStack(spacing: 10) {
            if let index = browsing?.week.keys.firstIndex(of: trip.stableKey) {
                WeekStopBadge(number: index + 1, trip: trip, selected: isSelected)
                    .background {
                        if let connector {
                            Rectangle().fill(Color.accentColor.opacity(0.4)).frame(width: 2)
                                .padding(.top, connector.isFirst ? 0 : -22)
                                .padding(.bottom, connector.isLast ? 0 : -22)
                        }
                    }
            } else {
                if let connector {
                    EvTripRouteConnector(isFirst: connector.isFirst, isLast: connector.isLast)
                }
                EvCalendarMarker(subscriptionID: trip.subscriptionId)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(trip.displayTitle)
                    .multilineTextAlignment(.leading)
                    .font(.subheadline.weight(isSelected ? .bold : .medium))
                    .strikethrough(trip.excluded)
                Text(trip.detail(timeZoneID: timeZoneID))
                    .multilineTextAlignment(.leading)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            Spacer(minLength: 4)
        }
        .foregroundStyle(isSelected ? Color.emphasis : (isPlanned ? Color.primary : Color.secondary))
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func row(_ trip: EvTripForecast, connector: (isFirst: Bool, isLast: Bool)?) -> some View {
        let isSelected = browsing.map { $0.key == trip.stableKey }
            ?? (selectsOnMap && model.focus == .trip(trip.stableKey))
        let content = tripLabel(trip, connector: connector, isSelected: isSelected)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                if selectsOnMap, browsing?.canSelect(trip) ?? true {
                    Button {
                        if let browsing { browsing.selectTrip(trip) } else { model.tapTrip(trip.stableKey) }
                    } label: { content }
                        .buttonStyle(.borderless)
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityHint("Shows this trip on the map")
                } else {
                    content.accessibilityElement(children: .combine)
                }
                EvTripActionMenu(
                    trip: trip, previousTripTitle: model.previousActiveTrip(before: trip)?.displayTitle,
                    onToggleExcluded: { model.toggleExcluded(trip) },
                    onToggleCombined: { model.toggleCombined(trip) },
                    onIgnorePlace: { ignoring = trip })
                    .buttonStyle(.borderless)
            }
            if browsing == nil, isSelected, let stop = stops.first(where: { $0.id == trip.stableKey }) {
                OpenInMapsButton(place: .stop(stop))
                    .font(.caption)
            }
        }
        .modifier(EvTripRowActionsModifier(
            trip: trip, previousTripTitle: model.previousActiveTrip(before: trip)?.displayTitle,
            onToggleExcluded: { model.toggleExcluded(trip) },
            onToggleCombined: { model.toggleCombined(trip) },
            onIgnorePlace: { ignoring = trip }))
        .listRowBackground(isSelected && browsing != nil ? Color.accentColor.opacity(0.12) : nil)
        .id(trip.stableKey)
    }
}

struct TripListSelection {
    let day: String?
    let key: String?
    let week: SmartShiftWeek
    let selectDay: (String) -> Void
    let selectTrip: (EvTripForecast) -> Void

    func canSelect(_ trip: EvTripForecast) -> Bool {
        week.keys.contains(trip.stableKey)
    }
}

struct WeekStopBadge: View {
    let number: Int
    let trip: EvTripForecast
    let selected: Bool
    @Environment(\.tripCalendars) private var calendars

    var body: some View {
        let calendar = calendars.first { $0.id == trip.subscriptionId }
        let tint = calendar.map { EvCalendarColor($0).tint } ?? .mint
        Text("\(number)").font(.caption.bold())
            .foregroundStyle(selected ? Color.white : .black)
            .frame(minWidth: 26, minHeight: 26)
            .background(selected ? Color.blue : tint, in: Circle())
            .accessibilityLabel("Stop \(number)")
    }
}
