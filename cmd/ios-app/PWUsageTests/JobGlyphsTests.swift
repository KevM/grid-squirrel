import Foundation
import PWUsageCore
import Testing
import UIKit

@Suite("Job glyphs")
struct JobGlyphsTests {
    @Test("The gallery has no repeats and every symbol exists on this system")
    func galleryIsCleanAndReal() {
        #expect(Set(JobGlyphs.gallery).count == JobGlyphs.gallery.count)
        #expect(JobGlyphs.gallery.count >= 24)
        for name in JobGlyphs.gallery {
            #expect(UIImage(systemName: name) != nil, "\(name)")
        }
    }
}
