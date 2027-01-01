import PWUsageCore
import SwiftUI

/// The tab bar's accessory while the solar system is being found: a tiny compass, the title and
/// day count, and a track where a dot glides in for each downloaded day. Inline it is just the
/// compass and the track. Without a location it asks for one instead. A system found while nobody
/// was watching waits here until it is opened.
@available(iOS 26.0, *)
struct SolarSystemBanner: View {
    let model: SolarSystemBannerModel
    /// Kept by the tab view and fed every change of days.
    let clocks: SolarSystemBannerClocks
    let onOpen: () -> Void
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    /// True from a new glide or arc until the last one ends; the timeline sleeps otherwise.
    @State private var isMoving = false

    private var isInline: Bool { placement == .inline }
    private var radius: CGFloat { isInline ? 11 : 15 }
    private static let foundWedgeWidth = 18.0

    var body: some View {
        Button(action: onOpen) {
            Group {
                switch model.mode {
                case .needsLocation: needsLocation
                case .found: found
                case .loading: loading
                }
            }
            .padding(.horizontal, 16)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(model.accessibilityLabel)
        .accessibilityHint("Opens Solar System in Settings")
        .accessibilityAddTraits(.isButton)
    }

    private var needsLocation: some View {
        HStack(spacing: 10) {
            Image(systemName: "mappin.and.ellipse").foregroundStyle(SolarSystemColors.clear)
            Text("Add your location to find your solar system")
                .font(.subheadline)
                .lineLimit(isInline ? 1 : 2)
                .minimumScaleFactor(0.85)
            Spacer(minLength: 0)
        }
    }

    /// Waits, still, until opened: the compass closed on the direction that was found.
    private var found: some View {
        HStack(spacing: 10) {
            Canvas { canvas, size in
                let center = CGPoint(x: size.width / 2, y: size.height / 2)
                drawCompass(canvas, center: center, azimuth: model.wedgeCenter, width: Self.foundWedgeWidth)
            }
            .frame(width: 2 * radius, height: 2 * radius)
            .accessibilityHidden(true)
            if isInline {
                Text(model.inlineTitle).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.8)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    Text(model.title).font(.subheadline.weight(.semibold)).minimumScaleFactor(0.8)
                    Text(model.detailText).font(.caption).foregroundStyle(.secondary).minimumScaleFactor(0.8)
                }
            }
            Spacer(minLength: 0)
        }
        .lineLimit(1)
    }

    private var loading: some View {
        // Only while loading in the foreground (the banner shows only then), not waiting, and a dot
        // is moving: between slices the drawing is still, so the timeline sleeps.
        let animates = !reduceMotion && !model.isPaused && scenePhase == .active && isMoving
        return TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !animates)) { context in
            HStack(spacing: 10) {
                Color.clear.frame(width: 2 * radius, height: 2 * radius)
                if !isInline {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(SiteHistoryPresentation.title).font(.subheadline.weight(.semibold))
                            .minimumScaleFactor(0.8)
                        Text(model.countText).font(.caption).foregroundStyle(.secondary)
                    }
                    .lineLimit(1)
                }
                // The label takes its natural width first. Only the remaining
                // space belongs to the dots, even while the track is idle.
                Spacer(minLength: 12)
                    .anchorPreference(key: BannerTrackStart.self, value: .bounds) { $0 }
            }
            .overlayPreferenceValue(BannerTrackStart.self) { anchor in
                GeometryReader { geometry in
                    let start = anchor.map { geometry[$0].minX } ?? geometry.size.width
                    // A paused timeline keeps the date it paused at. Draw the settled state.
                    let settled = max(context.date, .now)
                    let now = reduceMotion ? Date.distantFuture : animates ? context.date : settled
                    Canvas { canvas, size in
                        draw(canvas, size: size, trackStart: start, now: now)
                    }
                }
                .allowsHitTesting(false)
            }
        }
        .task(id: clocks.motionEnd) {
            guard let end = clocks.motionEnd, end > .now else {
                isMoving = false
                return
            }
            isMoving = true
            try? await Task.sleep(for: .seconds(end.timeIntervalSinceNow))
            if !Task.isCancelled { isMoving = false }
        }
    }

    // MARK: - Drawing

    private func draw(_ context: GraphicsContext, size: CGSize, trackStart: CGFloat, now: Date) {
        let center = CGPoint(x: radius, y: size.height / 2)
        var compass = context
        compass.opacity = model.isPaused ? 0.45 : 1
        let landed = clocks.landed(model.days, at: now)
        let width = landed > 0
            ? SolarSystemWedge.bannerWidth(clearDays: landed, fittedRange: model.fittedRange) : nil
        drawCompass(compass, center: center, azimuth: model.wedgeCenter, width: width)
        for item in SolarSystemFlight.bannerDots(
            model: model, clocks: clocks, at: now,
            track: .init(size: size, radius: radius, isInline: isInline, trackStart: trackStart)
        ) {
            dot(context, item.position, radius: item.radius, type: item.type, opacity: item.opacity)
        }
    }

    private func rimPoint(_ azimuth: Double, center: CGPoint) -> CGPoint {
        SolarSystemFlight.rimPoint(azimuth, center: center, radius: radius)
    }

    /// The ring and, once there's a direction, its wedge and center line.
    private func drawCompass(_ context: GraphicsContext, center: CGPoint, azimuth: Double, width: Double?) {
        let ring = Path(ellipseIn: CGRect(
            x: center.x - radius, y: center.y - radius, width: 2 * radius, height: 2 * radius))
        context.stroke(ring, with: .color(SolarSystemColors.ring), lineWidth: 1)
        guard let width else { return }
        var wedge = Path()
        wedge.move(to: center)
        for step in 0 ... 16 {
            wedge.addLine(to: rimPoint(azimuth - width / 2 + width * Double(step) / 16, center: center))
        }
        wedge.closeSubpath()
        context.fill(wedge, with: .color(SolarSystemColors.wedge.opacity(0.55)))
        var line = Path()
        line.move(to: center)
        line.addLine(to: rimPoint(azimuth, center: center))
        context.stroke(line, with: .color(SolarSystemColors.ray), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
    }

    private func dot(
        _ context: GraphicsContext, _ point: CGPoint, radius: CGFloat, type: SolarDayType?, opacity: Double
    ) {
        let shape = Path(ellipseIn: CGRect(
            x: point.x - radius, y: point.y - radius, width: 2 * radius, height: 2 * radius))
        if type == .noProduction {
            context.stroke(shape, with: .color(SolarSystemColors.noProduction.opacity(opacity)),
                           style: StrokeStyle(lineWidth: 1, dash: [1.5, 1.5]))
        } else {
            context.fill(shape, with: .color(SolarSystemColors.color(type).opacity(opacity)))
        }
    }
}

private struct BannerTrackStart: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}
