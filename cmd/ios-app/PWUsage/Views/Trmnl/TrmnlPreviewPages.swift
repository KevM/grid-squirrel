import SwiftUI

/// Both presentations select by screen identity. A stale page callback can
/// never select the new occupant of a deleted or reordered index.
struct TrmnlPreviewPages: View {
    let editor: TrmnlScreensEditorModel

    var body: some View {
        TabView(selection: Binding(get: { editor.selectedScreenID }, set: { editor.selectScreen(id: $0) })) {
            ForEach(editor.screens) { screen in
                TrmnlPreviewContent(state: editor.preview(for: screen))
                    .tag(Optional(screen.id))
            }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
    }
}
