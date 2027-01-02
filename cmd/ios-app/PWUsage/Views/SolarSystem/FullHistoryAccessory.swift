import SwiftUI

/// The tab bar's accessory for the full history: the offer to load it, its progress while it loads, and the
/// one-time finish notice. Its own wording, so it is not mistaken for the layout import. Opens the Solar
/// System screen scrolled to its Full History section, which holds the load.
@available(iOS 26.0, *)
struct FullHistoryAccessory: View {
    let content: FullHistoryAccessoryContent
    let onOpen: () -> Void
    var onDismiss: () -> Void = {}
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
        HStack(spacing: 0) {
            Button(action: onOpen) {
                HStack(spacing: 10) {
                    if content.kind == .loading { ProgressView() }
                    if placement == .inline || content.detail.isEmpty {
                        Text(content.title).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.8)
                    } else {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(content.title).font(.subheadline.weight(.semibold))
                            Text(content.detail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .lineLimit(1)
                .padding(.leading, 16)
                .padding(.trailing, content.kind == .loading ? 16 : 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(content.accessibilityLabel)
            .accessibilityHint("Opens Solar System in Settings")
            .accessibilityAddTraits(.isButton)
            if content.kind != .loading {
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
