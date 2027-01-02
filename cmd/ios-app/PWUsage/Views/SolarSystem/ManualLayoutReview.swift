import PWUsageCore
import SwiftUI

/// Entered and detected values side by side before saving. Differences are information only:
/// Save is always available, since the owner knows their roof better than the fit does.
struct ManualLayoutReview: View {
    let layout: ManualSolarLayout
    let detected: DetectedSolarLayout?
    let isSaving: Bool
    let onSave: () async -> Void

    var body: some View {
        let review = ManualLayoutSummary(layout: layout, detected: detected, now: .now)
        List {
            Section("You entered") {
                LabeledContent("Total size", value: review.size)
                ForEach(review.faces) { face in
                    LabeledContent(face.size, value: face.direction)
                }
            }
            if let production = review.production {
                Section("Found from your production") {
                    LabeledContent("Production implies", value: production.size)
                    ForEach(Array(production.planes.enumerated()), id: \.offset) { _, plane in
                        LabeledContent(plane.direction, value: plane.tilt)
                    }
                }
            }
            differencesSection(review.differences)
        }
        .navigationTitle("Review")
        .inlineNavigationTitle()
        .safeAreaInset(edge: .bottom) { saveBar }
    }

    /// Save is a full-width button pinned to the bottom, so it is always in reach and easy to hit.
    private var saveBar: some View {
        ProminentActionButton(title: "Save", busyTitle: "Saving…", isBusy: isSaving) {
            Task { await onSave() }
        }
        .controlSize(.large)
        .padding(.horizontal)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func differencesSection(_ differences: [String]) -> some View {
        Section {
            if differences.isEmpty {
                Text("What you entered matches what was found.")
            } else {
                ForEach(Array(differences.enumerated()), id: \.offset) { _, message in
                    Text(message)
                }
            }
        } header: {
            Text("Differences")
        } footer: {
            if !differences.isEmpty {
                Text("You can still save. These only point at what might be worth a second look.")
            }
        }
    }
}
