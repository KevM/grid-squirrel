import Foundation

/// The native device canvas is shared by WebKit, the editor and the full-screen layout.
enum TrmnlDisplay {
    static let screenSize = CGSize(width: 800, height: 480)
    static let aspectRatio = screenSize.width / screenSize.height

    static func scale(for width: CGFloat) -> CGFloat {
        width / screenSize.width
    }
}
