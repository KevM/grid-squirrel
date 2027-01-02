import PWUsageCore
import SwiftUI

/// One linked calendar. Changes save as they happen: the #tag toggle at once, the label on Return or
/// on leaving, the distance after a pause in tapping or immediately on leaving.
struct EvCalendarEditView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let calendar: EvCalendarModel
    let homeLocation: () -> HomeLocationSheet
    let model: EvCalendarSettingsModel
    let subscriptionID: String

    @State private var isHomeLocationPresented = false
    @State private var edit = EvCalendarEditSession()
    @State private var isConfirmingRemove = false
    private var subscription: EvCalendarSubscription? {
        model.subscriptions.first { $0.id == subscriptionID }
    }

    var body: some View {
        if let subscription {
            form(for: subscription)
        }
    }

    private func form(for subscription: EvCalendarSubscription) -> some View {
        let name = EvCalendarRowContent.displayName(subscription)
        let binding = Binding(
            get: { edit.fields ?? EvCalendarFields(subscription) },
            set: { edit.fields = $0 }
        )
        return Form {
            fieldsSection(binding)
            if let errorMessage = edit.errorMessage ?? model.errorMessage {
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
                homeLocation()
            }
        }
        .confirmationDialog(
            "Remove \(name)?", isPresented: $isConfirmingRemove, titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) { Task {
                if await edit.remove(subscriptionID, in: model) { dismiss() }
            } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(EvCalendarSettingsView.removeMessage)
        }
        .onChange(of: calendar.locationSyncRevision) {
            Task { await model.load() }
        }
        .onDisappear {
            edit.finish(subscriptionID, in: model)
        }
    }

    private func fieldsSection(_ binding: Binding<EvCalendarFields>) -> some View {
        Section {
            TextField("Label", text: binding.label)
                .onSubmit { Task { await edit.save(subscriptionID, in: model) } }
            colorPicker(binding.color)
            Toggle("Only events with a car #tag", isOn: binding.taggedOnly)
                .onChange(of: binding.wrappedValue.taggedOnly) { _, _ in
                    Task { await edit.save(subscriptionID, in: model) }
                }
            EvCalendarRoundTripStepper(miles: binding.maxRoundTripMiles)
                .task(id: binding.wrappedValue.maxRoundTripMiles) {
                    await edit.saveDistanceAfterPause(subscriptionID, in: model)
                }
        }
    }

    private func colorPicker(_ selection: Binding<EvCalendarColor>) -> some View {
        LabeledContent {
            EvCalendarSwatches(selection: selection)
                .onChange(of: selection.wrappedValue) { _, _ in Task { await edit.save(subscriptionID, in: model) } }
        } label: {
            Text("Color")
            Text(selection.wrappedValue.rawValue.capitalized)
        }
    }

    private func syncSection(for subscription: EvCalendarSubscription) -> some View {
        Section {
            LabeledContent("Car tags found") {
                Text(EvCalendarEditSession.tags(subscription.matchedTags))
                    .multilineTextAlignment(.trailing)
            }
            LabeledContent("Provider", value: CalendarProviderGuide.name(forHost: subscription.urlHost))
            if calendar.isUpdatingTrips {
                TripUpdateStatus()
            } else {
                status(of: subscription)
            }
            if model.needsHomeLocation(for: subscriptionID) {
                CalendarHomeLocationButton(model: model, isPresented: $isHomeLocationPresented)
            }
            syncButton
            if calendar.forecast.refreshFailed, model.errorMessage == nil {
                Text(EvCalendarSettingsModel.refreshFailure)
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
                await edit.sync(subscriptionID, in: model)
            }
        } label: {
            BusyRowLabel(isBusy: model.isSyncing) {
                Label(model.isSyncing ? "Syncing…" : "Sync Now", systemImage: "arrow.triangle.2.circlepath")
            }
        }
        .disabled(!model.canSync || calendar.isUpdatingTrips)
        .allowsHitTesting(!model.isSyncing)
    }
}
