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
            Section {
                TextField("Label", text: binding.label)
                    .onSubmit { Task { await save() } }
                colorPicker(binding.color)
                Toggle("Only events with a car #tag", isOn: binding.taggedOnly)
                    .onChange(of: binding.wrappedValue.taggedOnly) { _, _ in Task { await save() } }
                EvCalendarRoundTripStepper(miles: binding.maxRoundTripMiles)
                    .task(id: binding.wrappedValue.maxRoundTripMiles) {
                        await saveDistanceAfterPause()
                    }
            }
            if let errorMessage = errorMessage ?? model.errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            syncSection(for: subscription)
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

    private func colorPicker(_ color: Binding<EvCalendarColor>) -> some View {
        Picker("Color", selection: color) {
            ForEach(EvCalendarColor.allCases, id: \.self) { color in
                Label {
                    Text(color.rawValue.capitalized)
                } icon: {
                    Image(systemName: "circle.fill").foregroundStyle(color.tint)
                }
                .tag(color)
            }
        }
        .onChange(of: color.wrappedValue) { _, _ in Task { await save() } }
    }

    private func syncSection(for subscription: EvCalendarSubscription) -> some View {
        Section {
            LabeledContent("Car tags found") {
                if let tags = subscription.matchedTags {
                    Text(tags.isEmpty ? "No matches" : tags.map { "#\($0)" }.joined(separator: " "))
                        .multilineTextAlignment(.trailing)
                } else {
                    Text("Sync to check")
                }
            }
            LabeledContent("Provider", value: CalendarProviderGuide.name(forHost: subscription.urlHost))
            if coordinator.isUpdatingTrips {
                TripUpdateStatus()
            } else {
                status(of: subscription)
            }
            if model.needsHomeLocation(for: subscriptionID) {
                CalendarHomeLocationButton(model: model, isPresented: $isHomeLocationPresented)
            }
            syncButton
            if coordinator.evForecastRefreshFailed, model.errorMessage == nil {
                Text("Could not refresh calendar trips. Try syncing again.")
            }
        } footer: {
            Text("To use a different link, remove this calendar and add it again.")
        }
    }

    private func status(of subscription: EvCalendarSubscription) -> some View {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        return Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(status.label)
                if let detail = status.detail {
                    Text(detail).font(.footnote).foregroundStyle(.secondary)
                }
                if let fetched = subscription.lastFetchedAt,
                   let text = EvCalendarSyncStatusPresentation.lastChecked(fetched, locale: locale) {
                    Text("Last checked \(text)").font(.footnote).foregroundStyle(.secondary)
                }
            }
        } icon: {
            Image(systemName: status.systemImage).foregroundStyle(status.color)
        }
    }

    private var syncButton: some View {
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
    }

    private func saveDistanceAfterPause() async {
        guard let miles = fields?.maxRoundTripMiles else { return }
        let result = await model.saveDistanceAfterPause(subscriptionID, miles: miles) {
            isRemoved ? nil : fields
        }
        if !Task.isCancelled { errorMessage = result }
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
