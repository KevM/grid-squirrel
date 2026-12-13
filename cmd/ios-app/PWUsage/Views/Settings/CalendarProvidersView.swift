import SwiftUI

/// "Where do I find this link?": the providers, each with short steps and its own help page.
struct CalendarProvidersView: View {
    var body: some View {
        List(CalendarProviderGuide.all) { guide in
            NavigationLink(guide.name) { CalendarProviderStepsView(guide: guide) }
        }
        .navigationTitle("Find Your Calendar Link")
        .inlineNavigationTitle()
    }
}

private struct CalendarProviderStepsView: View {
    let guide: CalendarProviderGuide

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
        }
        .navigationTitle(guide.name)
        .inlineNavigationTitle()
    }
}
