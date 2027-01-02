import SwiftUI

/// The site's Trmnl screen at the width it is given. The web view is laid out at the device's own
/// 800 by 480 and scaled here, rather than leaving the scaling to the page's viewport tag, which
/// WebKit does not apply reliably to a view that has no size when the page loads.
struct TrmnlPreview: View {
    let document: String

    var body: some View {
        GeometryReader { proxy in
            TrmnlPreviewWebView(document: document)
                .frame(width: TrmnlDisplay.screenSize.width, height: TrmnlDisplay.screenSize.height)
                .scaleEffect(TrmnlDisplay.scale(for: proxy.size.width), anchor: .topLeading)
                .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
        }
        .aspectRatio(TrmnlDisplay.aspectRatio, contentMode: .fit)
    }
}
