import PWUsageCore
import SwiftUI

/// Picks the day of the month a bill starts and saves it. Shared by the Settings row and the
/// first-run prompt, so both save the same way and fail the same way.
struct BillingDayForm: View {
    var title: String?
    var message: String?
    let buttonTitle: String
    let save: (Int) async throws -> Void
    var onSaved: () -> Void = {}

    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var day: Int
    @State private var saving: BillingDaySaving

    init(
        initialDay: Int, title: String? = nil, message: String? = nil, buttonTitle: String,
        save: @escaping (Int) async throws -> Void, onSaved: @escaping () -> Void = {},
        saving: BillingDaySaving? = nil
    ) {
        _saving = State(initialValue: saving ?? BillingDaySaving())
        _day = State(initialValue: BillingDayPresentation.days.contains(initialDay) ? initialDay : 1)
        self.title = title
        self.message = message
        self.buttonTitle = buttonTitle
        self.save = save
        self.onSaved = onSaved
    }

    var body: some View {
        Form {
            if title != nil || message != nil {
                Section { intro }
            }
            Section {
                if sizeClass == .regular {
                    dayPicker.pickerStyle(.menu)
                } else {
                    dayPicker.pickerStyle(.wheel)
                }
            } footer: {
                Text(BillingDayPresentation.footer)
            }
            Section {
                ProminentActionButton(
                    title: saving.savedDay == day ? "Saved" : buttonTitle,
                    busyTitle: BillingDayPresentation.savingTitle, isBusy: saving.isSaving,
                    isEnabled: saving.savedDay != day, fillsWidth: sizeClass != .regular, action: submit
                )
                .accessibilityIdentifier("billing-day.save")
                if saving.failed {
                    Label(BillingDayPresentation.saveFailure, systemImage: "exclamationmark.triangle")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var dayPicker: some View {
        Picker(BillingDayPresentation.settingTitle, selection: $day) {
            ForEach(BillingDayPresentation.days, id: \.self) { Text("\($0)").tag($0) }
        }
        .disabled(saving.isSaving)
    }

    @ViewBuilder private var intro: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(title).font(.title3.weight(.semibold)) }
            if let message { Text(message).font(.subheadline).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
    }

    private func submit() {
        Task {
            if await saving.run(day: day, save: save) { onSaved() }
        }
    }
}

/// Settings > Utility > Bill start day, shown in a sheet. It stays up while saving, so a save can't
/// finish after Cancel or fail unseen.
struct BillingDaySettingsView: View {
    let day: Int
    let save: (Int) async throws -> Void
    @State var saving = BillingDaySaving()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        BillingDayForm(
            initialDay: day, buttonTitle: "Save", save: save, onSaved: { dismiss() }, saving: saving)
            .navigationTitle(BillingDayPresentation.settingTitle)
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(saving.isSaving)
                }
            }
            .interactiveDismissDisabled(saving.isSaving)
    }
}

/// Shown once for a site nobody has chosen a billing day for. Not now, or a swipe down, puts it off
/// until the next launch.
struct BillingDayPromptSheet: View {
    let site: MobileSite
    let save: (Int) async throws -> Void
    let onNotNow: () -> Void

    var body: some View {
        NavigationStack {
            BillingDayForm(
                initialDay: site.billingDay,
                title: BillingDayPresentation.promptTitle,
                message: BillingDayPresentation.promptMessage,
                buttonTitle: "Confirm",
                save: save
            )
            .navigationTitle(site.name)
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Not now", action: onNotNow) }
            }
        }
    }
}
