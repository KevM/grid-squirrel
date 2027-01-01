import Foundation
import PWUsageCore

enum SolarSystemFlight {
    struct Dot {
        let position: CGPoint
        let radius: CGFloat
        let type: SolarDayType?
        let opacity: Double
    }

    struct Track {
        let size: CGSize
        let radius: CGFloat
        let isInline: Bool
        let trackStart: CGFloat
    }

    static func bannerDots(
        model: SolarSystemBannerModel, clocks: SolarSystemBannerClocks, at now: Date,
        track: Track
    ) -> [Dot] {
        let radius = track.radius
        let size = track.size
        let center = CGPoint(x: radius, y: size.height / 2)
        let trackRight = size.width - 4
        let trackLeft = track.isInline ? 2 * radius + 10 : max(trackRight - 96, track.trackStart)
        let ease = SolarSystemSceneClocks.ease
        return model.days.suffix(30).compactMap { day in
            if let glide = clocks.glide(day.day, at: now) {
                let along = trackRight - (trackRight - trackLeft) * ease(glide)
                let fade = min(glide * 4, 1) * (1 - min(max((glide - 0.85) / 0.15, 0), 1))
                return Dot(position: CGPoint(x: along, y: center.y), radius: 2.6, type: day.type, opacity: fade)
            } else if let arc = clocks.arc(day.day, at: now) {
                let target = rimPoint(model.wedgeCenter, center: center, radius: radius)
                let start = CGPoint(x: trackLeft, y: center.y)
                let control = CGPoint(x: (start.x + target.x) / 2, y: min(start.y, target.y) - 16)
                let point = bezier(start, control, target, ease(arc))
                return Dot(position: point, radius: 2.8, type: .clear, opacity: 1)
            }
            return nil
        }
    }

    static func rimPoint(_ azimuth: Double, center: CGPoint, radius: CGFloat) -> CGPoint {
        let radians = azimuth * .pi / 180
        return CGPoint(x: center.x + sin(radians) * radius, y: center.y - cos(radians) * radius)
    }

    static func bezier(_ start: CGPoint, _ control: CGPoint, _ end: CGPoint, _ time: Double) -> CGPoint {
        let inverse = 1 - time
        return CGPoint(
            x: inverse * inverse * start.x + 2 * inverse * time * control.x + time * time * end.x,
            y: inverse * inverse * start.y + 2 * inverse * time * control.y + time * time * end.y)
    }
}
