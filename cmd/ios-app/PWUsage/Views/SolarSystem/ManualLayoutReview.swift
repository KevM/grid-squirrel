import PWUsageCore
import SwiftUI

/// Entered and detected values side by side before saving. Differences are information only:
/// Save is always available, since the owner knows their roof better than the fit does.
struct ManualLayoutReview: View {
    let layout: ManualSolarLayout
    let detected: DetectedSolarLayout?
    let isSaving: Bool
    let onSave: () async -> Void

    private var flags: [ManualLayoutFlag] {
        ManualLayoutComparison.flags(manual: layout, detected: detected, on: .now)
    }

    var body: some View {
        List {
            Section("You entered") {
                LabeledContent("Total size", value: SolarSystemFormatting.kilowatts(layout.nameplateKw(on: .now)))
                ForEach(layout.systems) { system in
                    ForEach(system.faces) { face in entered(face) }
                }
            }
            if let detected, detected.status == .detected {
                Section("Found from your production") {
                    LabeledContent("Production implies", value: SolarSystemFormatting.kilowatts(
                        detected.planes.reduce(0) { $0 + $1.effectiveKw }))
                    ForEach(Array(detected.planes.enumerated()), id: \.offset) { _, plane in
                        LabeledContent(
                            SolarSystemFormatting.direction(plane.azimuth),
                            value: "\(Int(plane.tilt.rounded()))° tilt")
                    }
                }
            }
            differencesSection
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

    private func entered(_ face: ManualSolarFace) -> some View {
        let direction = face.azimuthDegrees.map(SolarSystemFormatting.direction) ?? "Direction found"
        return LabeledContent(
            SolarSystemFormatting.panelSize(face), value: direction)
    }

    @ViewBuilder private var differencesSection: some View {
        Section {
            if flags.isEmpty {
                Text("What you entered matches what was found.")
            } else {
                ForEach(Array(flags.enumerated()), id: \.offset) { _, flag in
                    Text(SolarSystemFormatting.message(for: flag))
                }
            }
        } header: {
            Text("Differences")
        } footer: {
            if !flags.isEmpty { Text("You can still save. These only point at what might be worth a second look.") }
        }
    }
}
