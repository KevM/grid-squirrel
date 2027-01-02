import Foundation

/// Work in screen points so the gap between badges stays readable at every map scale.
struct StopPinLayout {
    let centers: [CGPoint]

    init(anchors: [CGPoint], widths: [CGFloat], size: CGSize) {
        var placed: [CGRect] = []
        for (index, anchor) in anchors.enumerated() {
            let width = widths[index]
            let others = anchors.indices.filter { $0 != index }
            func distance(_ point: CGPoint) -> CGFloat { hypot(anchor.x - point.x, anchor.y - point.y) }
            let nearest = others.min { distance(anchors[$0]) < distance(anchors[$1]) }
            let neighbor = nearest.map { anchors[$0] } ?? anchor
            let angle = atan2(anchor.y - neighbor.y, anchor.x - neighbor.x)
            let crowded = others.contains {
                abs(anchors[$0].x - anchor.x) < (widths[$0] + width) / 2 + 8 &&
                    abs(anchors[$0].y - anchor.y) < 40
            }
            var candidates = crowded ? [] : [anchor]
            for radius: CGFloat in [32, 52, 72, 92] {
                for step: CGFloat in [0, 1, -1, 2, -2, 3, -3, 4] {
                    let direction = angle + step * .pi / 4
                    candidates.append(CGPoint(x: anchor.x + radius * cos(direction),
                                              y: anchor.y + radius * sin(direction)))
                }
            }
            let frames = candidates.map { point in
                CGRect(x: point.x - width / 2, y: point.y - 16, width: width, height: 32)
            }
            let bounds = CGRect(origin: .zero, size: size).insetBy(dx: 3, dy: 3)
            let frame = frames.first { rect in
                let padded = rect.insetBy(dx: -5, dy: -5)
                return bounds.contains(rect) && !placed.contains(where: padded.intersects) &&
                    !others.contains { padded.contains(anchors[$0]) }
            }
            placed.append(frame ?? frames[0])
        }
        centers = placed.map { CGPoint(x: $0.midX, y: $0.midY) }
    }
}
