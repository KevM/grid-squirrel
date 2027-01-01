import SwiftUI

/// The editor's preview filling the screen, turned to landscape on a phone. Everything else lives in the
/// black bars around it, so the screen itself is never covered: close, previous and next, and where the
/// screen is in the rotation. Swiping works too.
struct TrmnlFullScreenPreview: View {
    let editor: TrmnlScreensEditorModel
    let onClose: () -> Void
    @State private var presentation = TrmnlPreviewPresentation.live()

    var body: some View {
        // The outer reader respects the safe area, so it is the one that knows where the island and the home
        // indicator are; a reader that ignores the safe area reports no insets at all.
        GeometryReader { outer in
            content(insets: outer.safeAreaInsets)
        }
        .statusBarHidden()
        .persistentSystemOverlays(.hidden)
        .task { await presentation.open() }
        .onDisappear {
            Task { _ = await presentation.close() }
        }
    }

    private func content(insets: EdgeInsets) -> some View {
        GeometryReader { proxy in
            let layout = TrmnlFullScreenLayout(
                container: proxy.size,
                safe: .init(
                    leading: insets.leading, top: insets.top, trailing: insets.trailing, bottom: insets.bottom))
            ZStack {
                Color.black
                ZStack {
                    TrmnlPreviewPages(editor: editor).trmnlPlaced(in: layout.preview)
                    closeButton.trmnlPlaced(in: layout.closeButton)
                    step(by: -1, systemImage: "chevron.left", label: "Previous screen")
                        .trmnlPlaced(in: layout.previousButton)
                    step(by: 1, systemImage: "chevron.right", label: "Next screen")
                        .trmnlPlaced(in: layout.nextButton)
                    TrmnlScreenPosition(
                        editor: editor, captionStyle: .primary, arrangement: layout.isLandscape ? .inline : .stacked,
                        inactiveDot: .white.opacity(0.5))
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.white)
                        .trmnlPlaced(in: layout.position)
                }
                .opacity(presentation.phase == .visible ? 1 : 0)
                .animation(presentation.phase == .visible ? .easeIn(duration: 0.25) : .easeOut(duration: 0.15),
                           value: presentation.phase)
            }
        }
        .ignoresSafeArea()
    }

    private var closeButton: some View {
        circleButton(systemImage: "xmark", action: close)
            .accessibilityLabel("Close full screen")
            .accessibilityIdentifier("trmnl.fullscreen.close")
    }

    /// Moves to the previous or next screen; hidden, not removed, where there is none, so the bars do not shift.
    private func step(by offset: Int, systemImage: String, label: String) -> some View {
        let target = editor.selectedIndex + offset
        return circleButton(systemImage: systemImage) {
            withAnimation { editor.select(target) }
        }
        .opacity(editor.screens.indices.contains(target) ? 1 : 0)
        .disabled(!editor.screens.indices.contains(target))
        .accessibilityLabel(label)
    }

    private func circleButton(systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: TrmnlFullScreenLayout.buttonSize, height: TrmnlFullScreenLayout.buttonSize)
                .background(Color.white.opacity(0.18), in: Circle())
        }
    }

    /// Fades the screen out, turns the phone back under the black, and only then lets the cover go, so the
    /// editor behind is never seen mid-turn.
    private func close() {
        Task {
            if await presentation.close() { onClose() }
        }
    }
}

extension View {
    /// Sizes and centers the view on `rect`, in the coordinate space of the screen.
    func trmnlPlaced(in rect: CGRect) -> some View {
        frame(width: rect.width, height: rect.height).position(x: rect.midX, y: rect.midY)
    }
}

extension TrmnlPreviewPresentation {
    static func live() -> TrmnlPreviewPresentation {
        TrmnlPreviewPresentation(
            enter: { ScreenOrientation.enterLandscape() },
            settle: { try? await Task.sleep(for: ScreenOrientation.turnDuration) },
            restore: { await ScreenOrientation.restore(wasPortrait: $0) }
        )
    }
}
