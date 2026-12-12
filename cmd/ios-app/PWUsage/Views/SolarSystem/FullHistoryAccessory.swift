import SwiftUI

enum FullHistoryAccessoryKind: Equatable { case offer, loading }

/// The tab bar's accessory while the full history loads, and once for the offer to load it: its own
/// wording, so it is not mistaken for the layout import. Opens the Solar System screen, where the Full
/// History row holds the load.
@available(iOS 26.0, *)
struct FullHistoryAccessory: View {
    let kind: FullHistoryAccessoryKind
    let presentation: FullHistoryPresentation
    let onOpen: () -> Void
    var onDismiss: () -> Void = {}
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    private var title: String { kind == .offer ? "Load your full history" : "Loading history" }

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onOpen) {
                HStack(spacing: 10) {
                    if kind == .loading { ProgressView() }
                    if placement == .inline || presentation.accessoryDetail.isEmpty {
                        Text(title).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.8)
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(title).font(.subheadline.weight(.semibold))
                            Text(presentation.accessoryDetail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .lineLimit(1)
                .padding(.leading, 16)
                .padding(.trailing, kind == .offer ? 4 : 16)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(([title] + (presentation.accessoryDetail.isEmpty ? [] : [presentation.accessoryDetail]))
                .joined(separator: ". "))
            .accessibilityHint("Opens Solar System in Settings")
            .accessibilityAddTraits(.isButton)
            if kind == .offer {
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 12)
                        .frame(maxHeight: .infinity)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Not now")
            }
        }
    }
}
