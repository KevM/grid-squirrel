import SwiftUI

/// The tab bar's accessory for the full history: the offer to load it, its progress while it loads, and the
/// one-time finish notice. Its own wording, so it is not mistaken for the layout import. Opens the Solar
/// System screen scrolled to its Full History section, which holds the load.
@available(iOS 26.0, *)
struct FullHistoryAccessory: View {
    let kind: FullHistoryAccessoryKind
    /// The second line: the progress while loading, the finish sentence when done, otherwise empty.
    let detail: String
    let onOpen: () -> Void
    var onDismiss: () -> Void = {}
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    private var title: String {
        switch kind {
        case .offer: "Load your full history"
        case .loading: "Loading history"
        case .done: "Full history loaded"
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onOpen) {
                HStack(spacing: 10) {
                    if kind == .loading { ProgressView() }
                    if placement == .inline || detail.isEmpty {
                        Text(title).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.8)
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(title).font(.subheadline.weight(.semibold))
                            Text(detail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .lineLimit(1)
                .padding(.leading, 16)
                .padding(.trailing, kind == .loading ? 16 : 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(([title] + (detail.isEmpty ? [] : [detail])).joined(separator: ". "))
            .accessibilityHint("Opens Solar System in Settings")
            .accessibilityAddTraits(.isButton)
            if kind != .loading {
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
