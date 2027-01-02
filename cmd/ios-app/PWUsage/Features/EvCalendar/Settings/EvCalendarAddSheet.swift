import PWUsageCore
import SwiftUI

/// Adds a calendar. The link is checked on the phone as it's pasted; Add waits for a working link.
struct EvCalendarAddSheet: View {
    @Environment(\.dismiss) private var dismiss
    let model: EvCalendarSettingsModel

    @State private var draft = EvCalendarAddDraft(
        checker: CalendarLinkChecker(fetcher: URLSessionCalendarFeedFetcher()))
    private var isSaving: Bool { model.addProgress != nil }
    @State private var helpPath: [CalendarHelpRoute] = []

    var body: some View {
        NavigationStack(path: $helpPath) {
            Group {
                if let progress = model.addProgress {
                    syncProgress(progress)
                } else {
                    calendarForm
                }
            }
            .navigationTitle("Add Calendar")
            .inlineNavigationTitle()
            .toolbar {
                if !isSaving {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Add") { Task { await add() } }
                            .disabled(!draft.canAdd(to: model))
                    }
                }
            }
            .interactiveDismissDisabled(isSaving)
            .navigationDestination(for: CalendarHelpRoute.self, destination: helpPage)
        }
    }

    private func syncProgress(_ progress: EvCalendarSettingsModel.AddProgress) -> some View {
        VStack(spacing: 12) {
            ProgressView()
            if progress == .syncing {
                Text("Syncing calendars…").font(.headline)
                Text("Smart Shift checks your calendars for trips. The first sync can take a little longer.")
                    .foregroundStyle(.secondary)
            } else {
                Text("Calendar added").font(.headline)
                Text("Updating trips and your charging plan…").foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.center)
        .padding()
        .accessibilityElement(children: .combine)
    }

    private var calendarForm: some View {
        Form {
            Section {
                TextField("Label (e.g. Personal, Family)", text: $draft.fields.label)
                linkField
                if draft.checker.isPublicGoogleLink { googleWarning }
                if case .problem(let problem) = draft.checker.state {
                    problemRow(problem)
                }
                Toggle("Only events with a car #tag", isOn: $draft.fields.taggedOnly)
                EvCalendarRoundTripStepper(miles: $draft.fields.maxRoundTripMiles)
            } footer: {
                Text(
                    "Other members of this home can see your departure time, vehicle and estimated "
                        + "energy use. Appointment details stay private. Trips disappear when they end. "
                        + "Works with iCloud (Public Calendar link), Google Calendar (Secret address in iCal "
                        + "format), Outlook, and Fastmail. Turn on \"Only events with a car #tag\" when sharing "
                        + "one calendar across multiple cars. Links are encrypted at rest and never shown again."
                )
            }
            Section {
                NavigationLink("Where Do I Find This Link?", value: CalendarHelpRoute.providers)
            }
            if let errorMessage = draft.errorMessage {
                Section {
                    Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            }
        }
    }

    private var googleWarning: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Public Google Calendar link", systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text("This link may show only busy times. Smart Shift needs event locations to plan trips. "
                + "Use Google Calendar’s Secret address in iCal format.")
            NavigationLink("Find the secret address", value: CalendarHelpRoute.steps(providerID: "google"))
        }
        .font(.footnote)
    }

    @ViewBuilder private func helpPage(_ route: CalendarHelpRoute) -> some View {
        switch route {
        case .providers:
            CalendarProvidersView()
        case .steps(let providerID):
            if let guide = CalendarProviderGuide.all.first(where: { $0.id == providerID }) {
                CalendarProviderStepsView(guide: guide) { pasted in
                    draft.link = pasted
                    helpPath.removeAll()
                }
            }
        }
    }

    private var linkField: some View {
        HStack(spacing: 8) {
            TextField("https:// or webcal:// calendar link", text: $draft.link)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if draft.link.isEmpty {
                pasteButton
            } else {
                linkStatusIcon
                Button {
                    draft.link = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel("Clear calendar link")
            }
        }
    }

    /// The system Paste button: one tap, no clipboard permission prompt. Shown until there's a link.
    private var pasteButton: some View {
        PasteButton(payloadType: String.self) { strings in
            guard let pasted = strings.first else { return }
            Task { @MainActor in draft.link = pasted }
        }
        .labelStyle(.iconOnly)
        .buttonBorderShape(.capsule)
        .buttonStyle(.borderless)
    }

    @ViewBuilder private var linkStatusIcon: some View {
        switch draft.checker.state {
        case .idle:
            EmptyView()
        case .checking:
            ProgressView()
                .accessibilityLabel("Checking link")
        case .valid:
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(.green)
                .accessibilityLabel("Link works")
        case .problem:
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
        }
    }

    private func problemRow(_ problem: CalendarLinkProblem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(CalendarLinkRules.message(for: problem))
                .font(.footnote)
                .foregroundStyle(.orange)
            if problem == .unreachable {
                Button("Retry") { draft.checker.retry() }
                    .font(.footnote.weight(.medium))
            } else if problem == .webPage {
                NavigationLink("See where to find the iCal link", value: CalendarHelpRoute.providers)
                    .font(.footnote.weight(.medium))
            }
        }
    }

    private func add() async {
        if await draft.submit(to: model) { dismiss() }
    }
}

/// The Max Round Trip stepper, shared by adding and editing a calendar.
struct EvCalendarRoundTripStepper: View {
    @Binding var miles: Double

    var body: some View {
        Stepper(value: $miles, in: 20 ... 1000, step: 10) {
            HStack {
                Text("Max round trip")
                Spacer()
                Text("\(Int(miles)) mi")
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
        }
    }
}
