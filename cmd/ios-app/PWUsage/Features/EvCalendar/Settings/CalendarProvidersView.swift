import SwiftUI

/// Where the Add sheet's help pages go. Value-based so a paste can pop straight back to the form.
enum CalendarHelpRoute: Hashable {
    case providers
    case steps(providerID: String)
}

/// "Where do I find this link?": the providers, each with short steps and its own help page.
struct CalendarProvidersView: View {
    var body: some View {
        List(CalendarProviderGuide.all) { guide in
            NavigationLink(guide.name, value: CalendarHelpRoute.steps(providerID: guide.id))
        }
        .navigationTitle("Find Your Calendar Link")
        .inlineNavigationTitle()
    }
}

/// One provider's steps. `onPaste` gets a copied link, so someone back from Calendar (or with a link
/// from a computer, through Universal Clipboard) can paste it here instead of finding the form again.
struct CalendarProviderStepsView: View {
    let guide: CalendarProviderGuide
    let onPaste: (String) -> Void

    var body: some View {
        List {
            Section {
                ForEach(Array(guide.steps.enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text("\(index + 1).")
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                        Text(step)
                    }
                    .accessibilityElement(children: .combine)
                }
            } footer: {
                Text(guide.privacyNote)
            }
            Section {
                if let app = guide.app {
                    Link(app.title, destination: app.url)
                }
                Link("Open \(guide.name) Help", destination: guide.helpURL)
            }
            Section {
                pasteButton
            } footer: {
                Text("Copied the link? Paste it here to finish adding the calendar.")
            }
        }
        .navigationTitle(guide.name)
        .inlineNavigationTitle()
    }

    private var pasteButton: some View {
        PasteButton(payloadType: String.self) { strings in
            guard let pasted = strings.first else { return }
            Task { @MainActor in onPaste(pasted) }
        }
        .controlSize(.large)
        .buttonBorderShape(.capsule)
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
    }
}
