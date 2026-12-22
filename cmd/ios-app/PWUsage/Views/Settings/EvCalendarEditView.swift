import PWUsageCore
import SwiftUI

/// One linked calendar. Changes save as they happen: the #tag toggle at once, the label on Return or
/// on leaving, the distance after a pause in tapping or immediately on leaving.
struct EvCalendarEditView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @ObservedObject var coordinator: DashboardCoordinator
    let model: EvCalendarSettingsModel
    let subscriptionID: String

    @State private var isHomeLocationPresented = false
    @State private var fields: EvCalendarFields?
    @State private var isConfirmingRemove = false
    @State private var isRemoved = false
    @State private var errorMessage: String?

    private var subscription: EvCalendarSubscription? {
        model.subscriptions.first { $0.id == subscriptionID }
    }

    var body: some View {
        if let subscription {
            form(for: subscription)
        }
    }

    private func form(for subscription: EvCalendarSubscription) -> some View {
        let name = EvCalendarSettingsView.displayName(subscription)
        let binding = Binding(
            get: { fields ?? EvCalendarFields(subscription) },
            set: { fields = $0 }
        )
        return Form {
            Section("Details") {
                TextField("Label", text: binding.label)
                    .onSubmit { Task { await save() } }
                Toggle("Only events with a car #tag", isOn: binding.taggedOnly)
                    .onChange(of: binding.wrappedValue.taggedOnly) { _, _ in Task { await save() } }
                EvCalendarRoundTripStepper(miles: binding.maxRoundTripMiles)
                    .task(id: binding.wrappedValue.maxRoundTripMiles) {
                        await saveDistanceAfterPause(subscription)
                    }
            }
            if let errorMessage = errorMessage ?? model.errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            statusSection(for: subscription)
            syncSection
            Section {
                Button("Remove Calendar", role: .destructive) { isConfirmingRemove = true }
            }
        }
        .navigationTitle(name)
        .inlineNavigationTitle()
        .sheet(isPresented: $isHomeLocationPresented) {
            if model.canSync {
                HomeLocationSheet(coordinator: coordinator) { _ in }
            }
        }
        .confirmationDialog(
            "Remove \(name)?", isPresented: $isConfirmingRemove, titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) { Task { await remove() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(EvCalendarSettingsView.removeMessage)
        }
        .onChange(of: coordinator.evLocationSyncRevision) {
            Task { await model.load() }
        }
        .onDisappear {
            guard !isRemoved else { return }
            let pending = fields
            Task { await model.finishEditing(subscriptionID, fields: pending) }
        }
    }

    private func statusSection(for subscription: EvCalendarSubscription) -> some View {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        return Section {
            if coordinator.isUpdatingTrips {
                TripUpdateStatus()
            } else {
                Label(status.label, systemImage: status.systemImage)
                    .foregroundStyle(status.color)
                if let detail = status.detail {
                    Text(detail).font(.footnote).foregroundStyle(status.color)
                }
            }
            if model.needsHomeLocation(for: subscriptionID) {
                CalendarHomeLocationButton(model: model, isPresented: $isHomeLocationPresented)
            }
            if let fetched = subscription.lastFetchedAt,
               let text = EvCalendarSyncStatusPresentation.lastChecked(fetched, locale: locale) {
                Text("Last checked \(text)").font(.footnote).foregroundStyle(.secondary)
            }
        } header: {
            Text("Status")
        } footer: {
            Text("The calendar link can't be shown or changed. To use a different link, remove this calendar "
                + "and add it again.")
        }
    }

    private var syncSection: some View {
        Section {
            Button {
                Task {
                    errorMessage = nil
                    await model.syncNow(saving: fields.map { (subscriptionID, $0) })
                }
            } label: {
                BusyRowLabel(isBusy: model.isSyncing) {
                    Label(model.isSyncing ? "Syncing…" : "Sync Now", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            .disabled(!model.canSync || coordinator.isUpdatingTrips)
            .allowsHitTesting(!model.isSyncing)
            if coordinator.evForecastRefreshFailed, model.errorMessage == nil {
                Text("Could not refresh calendar trips. Try syncing again.")
            }
        } footer: {
            Text("Syncs all your linked calendars for this home.")
        }
    }

    // Each write syncs the calendar on the server. Group repeated taps into one save.
    private func saveDistanceAfterPause(_ subscription: EvCalendarSubscription) async {
        guard let miles = fields?.maxRoundTripMiles, miles != subscription.maxRoundTripMiles else { return }
        do { try await Task.sleep(for: .milliseconds(600)) } catch { return }
        guard !Task.isCancelled, !isRemoved, !model.isSyncing, fields?.maxRoundTripMiles == miles else { return }
        errorMessage = await model.finishEditing(subscriptionID, fields: fields)
    }

    private func save() async {
        guard let fields else { return }
        errorMessage = await model.update(subscriptionID, to: fields)
    }

    /// Pops back only once the calendar is gone; a failure stays here, edits intact.
    private func remove() async {
        guard await model.delete(subscriptionID) else {
            errorMessage = model.errorMessage
            return
        }
        isRemoved = true
        dismiss()
    }
}
