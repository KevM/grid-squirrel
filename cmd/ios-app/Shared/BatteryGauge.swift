import SwiftUI

/// A battery drawn from shapes: a faint outline and nub, a green fill at the live
/// charge, and the held reserve in the accent color. Stale states drop the green
/// (a stale green fill reads as fresh); final states draw fainter, without the hold.
struct BatteryGaugeView: View {
    @Environment(\.colorScheme) private var colorScheme

    let style: BatteryGaugeStyle
    let charge: Double?
    let holdLevel: Int?
    var isStale = false
    var isFinal = false

    var body: some View {
        GeometryReader { proxy in
            let gauge = BatteryGaugeGeometry(
                style: style, size: proxy.size, charge: charge, holdLevel: isFinal ? nil : holdLevel)
            let faint = isFinal ? 0.6 : 1.0
            let outline = Color.primary.opacity((style == .card ? 0.16 : 0.45) * faint)
            ZStack(alignment: .topLeading) {
                if let fill = gauge.fill, fill.width > 0 {
                    Path(fill)
                        .fill(fillStyle)
                        .clipShape(
                            Path(roundedRect: gauge.inner,
                                 cornerRadius: gauge.innerRadius, style: .continuous))
                }
                Path(roundedRect: gauge.body, cornerRadius: gauge.cornerRadius, style: .continuous)
                    .stroke(outline, lineWidth: gauge.lineWidth)
                Path(roundedRect: gauge.nub, cornerRadius: gauge.nub.width / 2)
                    .fill(outline)
                if let line = gauge.holdLine {
                    if style.dashedHoldLine {
                        let marker = Path { path in
                            path.move(to: CGPoint(x: line.midX, y: line.minY))
                            path.addLine(to: CGPoint(x: line.midX, y: line.maxY))
                        }
                        marker.stroke(
                            Color.emphasis,
                            style: StrokeStyle(lineWidth: line.width, dash: style == .card ? [5, 4] : [3, 2.5]))
                    } else {
                        Path(roundedRect: line, cornerRadius: line.width / 2)
                            .fill(Color.emphasis)
                    }
                }
            }
        }
    }

    /// A subtle left-to-right gradient that deepens toward the live charge edge, so the
    /// card's text sits over the faintest part. Stale charge stays a flat gray.
    private var fillStyle: AnyShapeStyle {
        let fade = isFinal ? 0.5 : 1.0
        guard !isStale else {
            return AnyShapeStyle(Color.secondary.opacity((style == .card ? 0.18 : 0.55) * fade))
        }
        let (start, end) = style == .card ? (0.06, 0.30) : (0.40, 0.70)
        let green = Color.batteryCharge(in: colorScheme)
        return AnyShapeStyle(LinearGradient(
            colors: [green.opacity(start * fade), green.opacity(end * fade)],
            startPoint: .leading, endPoint: .trailing))
    }
}

extension Color {
    static func batteryCharge(in scheme: ColorScheme) -> Color {
        // Battery swatches from the web styleguide (#10b981 / #4ade80).
        scheme == .dark
            ? Color(red: 74 / 255, green: 222 / 255, blue: 128 / 255)
            : Color(red: 16 / 255, green: 185 / 255, blue: 129 / 255)
    }
}
