import CoreGraphics

/// The editor pins a compact preview above the controls or gives it a
/// separate column. Use one measurement so the controls and preview agree.
struct TrmnlEditorLayout {
    static let pinnedPreviewMaxWidth: CGFloat = 340
    private static let margin: CGFloat = 12
    let size: CGSize

    var usesColumns: Bool { size.width >= 700 }

    var controlsWidth: CGFloat {
        min(max(size.width * 0.36, 300), 420)
    }

    var previewWidth: CGFloat {
        let width = size.width - controlsWidth - 2 * Self.margin
        let height = size.height - 2 * Self.margin
        return max(0, min(width, height * TrmnlPreview.aspectRatio))
    }
}
