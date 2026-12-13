import PWUsageCore
import SwiftUI

/// One linked calendar. Changes save as they happen: the #tag toggle at once, the label on Return or
/// on leaving, the round trip on leaving. The forecast refreshes once, on leaving.
struct EvCalendarEditView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let model: EvCalendarSettingsModel
    let subscriptionID: String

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
            }
            if let errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            statusSection(for: subscription)
            Section {
                Button("Remove Calendar", role: .destructive) { isConfirmingRemove = true }
            }
        }
        .navigationTitle(name)
        .inlineNavigationTitle()
        .confirmationDialog(
            "Remove \(name)?", isPresented: $isConfirmingRemove, titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) { Task { await remove() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(EvCalendarSettingsView.removeMessage)
        }
        .onDisappear {
            guard !isRemoved else { return }
            let pending = fields
            Task {
                if let pending { await model.update(subscriptionID, to: pending) }
                await model.endEditing()
            }
        }
    }

    private func statusSection(for subscription: EvCalendarSubscription) -> some View {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        return Section {
            Label(status.label, systemImage: status.systemImage)
                .foregroundStyle(status.color)
            if let detail = status.detail {
                Text(detail).font(.footnote).foregroundStyle(status.color)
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
