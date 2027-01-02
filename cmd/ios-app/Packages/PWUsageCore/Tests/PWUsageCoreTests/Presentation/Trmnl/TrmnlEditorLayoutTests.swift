import CoreGraphics
@testable import PWUsagePresentation
import Testing

@Suite("Trmnl editor sizing")
struct TrmnlEditorLayoutTests {
    @Test("Compact controls switch to columns at the editor breakpoint")
    func breakpoint() {
        let narrow = TrmnlEditorLayout(size: CGSize(width: 699, height: 500))
        let wide = TrmnlEditorLayout(size: CGSize(width: 700, height: 500))
        #expect(!narrow.usesColumns)
        #expect(wide.usesColumns)
        #expect(wide.controlsWidth == 300)
        #expect(wide.previewWidth == 376)
    }

    @Test("The preview fits both the short and wide sides of a resizable window")
    func availableRoom() {
        let wide = TrmnlEditorLayout(size: CGSize(width: 1600, height: 384))
        #expect(wide.controlsWidth == 420)
        #expect(wide.previewWidth == 600)
        let tiny = TrmnlEditorLayout(size: CGSize(width: 720, height: 10))
        #expect(tiny.previewWidth == 0)
    }

    @Test("Transient landscape bounds smaller than the previous safe area remain finite")
    func transientSize() {
        let layout = TrmnlFullScreenLayout(container: CGSize(width: 60, height: 40),
                                           safe: .init(leading: 54, trailing: 54))
        #expect(layout.preview.width == 0)
        #expect(layout.nextButton.midX.isFinite)
        #expect(layout.previousButton.midX.isFinite)
    }

    @Test("A scaled document fills the same 5 by 3 frame used by both previews")
    func displayCanvas() {
        #expect(TrmnlDisplay.screenSize == CGSize(width: 800, height: 480))
        #expect(TrmnlDisplay.scale(for: 400) == 0.5)
        #expect(TrmnlDisplay.scale(for: 0) == 0)
        let preview = TrmnlFullScreenLayout(container: CGSize(width: 424, height: 900)).preview
        #expect(preview.height == TrmnlDisplay.screenSize.height * TrmnlDisplay.scale(for: preview.width))
    }
}
