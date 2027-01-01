import PWUsageCore
import SwiftUI

/// Settings › EV Calendars: the linked calendars (tap to edit, swipe to delete, pull to sync) and, once there
/// are any, the ignored places. Charging notifications belong to the Smart Shift bell.
struct EvCalendarSettingsView: View {
    static let removeMessage = "Smart Shift will stop planning around its drives."

    static func displayName(_ subscription: EvCalendarSubscription) -> String {
        subscription.label.isEmpty ? CalendarProviderGuide.name(forHost: subscription.urlHost) : subscription.label
    }

    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String

    var verifiedGeneration: Int? {
        guard coordinator.canRequestAccountData, siteID == coordinator.selectedSiteID else { return nil }
        return coordinator.siteGeneration
    }

    var body: some View {
        if let generation = verifiedGeneration {
            EvCalendarSettingsContent(
                calendar: coordinator.evCalendar, siteID: siteID,
                homeLocation: { HomeLocationSheet(coordinator: coordinator) { _ in } },
                model: makeModel(generation: generation))
                .id(generation)
        } else {
            ContentUnavailableView(
                "Calendars unavailable", systemImage: "calendar",
                description: Text("Calendar settings will return when access to this home is verified.")
            )
            .navigationTitle("EV Calendars")
        }
    }

    func makeModel(generation: Int) -> EvCalendarSettingsModel {
        coordinator.evCalendar.makeSettingsModel(siteID: siteID, generation: generation)
    }
}

private struct EvCalendarSettingsContent: View {
    let calendar: EvCalendarModel
    let siteID: String
    let homeLocation: () -> HomeLocationSheet

    @State var model: EvCalendarSettingsModel
    @State private var isHomeLocationPresented = false
    @State private var isAddPresented = false
    @State private var pendingRemoval: EvCalendarSubscription?

    var body: some View {
        List {
            if let message = model.errorMessage {
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            calendarsContent
            if let account = calendar.scope?.accountScopeID, account != DemoSession.accountScopeID {
                DestinationWeatherSetting(account: account, site: siteID)
            }
            if !model.ignoredLocations.isEmpty { ignoredPlacesSection }
            #if DEBUG
                ChargingReminderTestSection(calendar: calendar, siteID: siteID)
            #endif
        }
        .refreshable { await refresh() }
        .navigationTitle("EV Calendars")
        .inlineNavigationTitle()
        .sheet(isPresented: $isAddPresented) { EvCalendarAddSheet(model: model) }
        .sheet(isPresented: $isHomeLocationPresented) {
            if model.canSync {
                homeLocation()
            }
        }
        .confirmationDialog(
            pendingRemoval.map { "Remove \(EvCalendarSettingsView.displayName($0))?" } ?? "",
            isPresented: Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }),
            titleVisibility: .visible,
            presenting: pendingRemoval
        ) { subscription in
            Button("Remove", role: .destructive) { Task { await model.delete(subscription.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(EvCalendarSettingsView.removeMessage)
        }
        .task(id: calendar.locationSyncRevision) {
            await load()
        }
        .task(id: calendar.forecast.live?.generatedAt) {
            adoptSyncStatus()
            await calendar.refreshTripsIfNeeded(force: false)
        }
    }

    private func load() async {
        await model.load()
        adoptSyncStatus()
        await calendar.loadForecast(covering: model.subscriptions)
    }

    /// Pulling syncs the calendars, or loads them when there are none to sync yet. It owns its task because
    /// SwiftUI can cancel a refresh when the list changes under it.
    private func refresh() async {
        await Task {
            if model.subscriptions.isEmpty { await load() } else { await model.syncNow() }
        }.value
    }

    private func adoptSyncStatus() {
        model.adoptSyncStatus(from: calendar.forecast.live?.subscriptions ?? [])
    }

    @ViewBuilder private var calendarStatus: some View {
        if model.isSyncing || calendar.isUpdatingTrips {
            TripUpdateStatus()
        } else if model.errorMessage == nil {
            if calendar.forecast.refreshFailed {
                Text("Could not refresh calendar trips. Try syncing again.")
            } else if let forecast = calendar.forecast.live, forecast.siteId == siteID,
                      let advice = forecast.calendarAdvice {
                Text(advice)
            }
        }
    }

    @ViewBuilder private var calendarsContent: some View {
        switch model.phase {
        case .loading:
            HStack(spacing: 10) {
                ProgressView()
                Text("Loading calendars…").foregroundStyle(.secondary)
            }
        case .failed(let message):
            Label(message, systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
                .foregroundStyle(.red)
        case .loaded where model.showsEmptyState:
            Section("Your Calendars") {
                EvCalendarEmptyStateCard { isAddPresented = true }
            }
        case .loaded:
            Section {
                if model.needsHomeLocation() {
                    CalendarHomeLocationButton(model: model, isPresented: $isHomeLocationPresented)
                }
                ForEach(model.subscriptions) { subscription in
                    NavigationLink {
                        EvCalendarEditView(
                            calendar: calendar, homeLocation: homeLocation,
                            model: model, subscriptionID: subscription.id)
                    } label: {
                        EvCalendarRow(
                            subscription,
                            tripCount: calendar.plannedTripCount(subscriptionID: subscription.id)
                        )
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button("Delete", role: .destructive) { pendingRemoval = subscription }
                    }
                }
                Button("Add Calendar", systemImage: "plus") { isAddPresented = true }
            } header: {
                Text("Your Calendars")
            } footer: {
                calendarStatus
            }
        }
    }

    private var ignoredPlacesSection: some View {
        Section {
            ForEach(model.ignoredLocations) { entry in
                Text(entry.label)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button("Restore") {
                            Task { await model.removeIgnoredPlace(entry.id) }
                        }
                    }
            }
        } header: {
            Text("Ignored Places")
        } footer: {
            Text("Trips here are left out of your plan. Swipe to restore one.")
        }
    }
}

struct CalendarHomeLocationButton: View {
    let model: EvCalendarSettingsModel
    @Binding var isPresented: Bool

    var body: some View {
        Button {
            isPresented = true
        } label: {
            Label("Set Home Location", systemImage: "house")
        }
        .disabled(!model.canSync || model.isSyncing)
    }
}

struct TripUpdateStatus: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("Updating trips…").font(.subheadline)
        }
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }
}
