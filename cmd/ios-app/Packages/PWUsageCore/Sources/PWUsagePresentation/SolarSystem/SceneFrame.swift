import Foundation
import PWUsageCore

/// One moment of the scene, shared by its layers: the camera, the wedge and the strip's presence.
struct SceneFrame {
    static let loadingHeight: CGFloat = 300
    /// Once the house stands: about a quarter of its height in gutter above and below.
    static let foundSceneHeight: CGFloat = 196

    /// The compass ring's radius in world units; the house is in meters on the same scale.
    static let ringRadius = 9.0
    static let rim = 8.2
    static let letterRadius = 10.1

    let camera: SolarSystemCamera
    let houseTime: TimeInterval?

    // A guard inside onChanged is too late: the gesture has already claimed
    // the swipe. Leave the loading compass to the surrounding list.
    func rotationTarget(width: CGFloat) -> CGSize? {
        guard houseTime != nil else { return nil }
        return CGSize(width: min(width, SceneFrame.loadingHeight), height: sceneHeight)
    }
    /// 0...1 through the tilt; 0 while still loading.
    let build: Double
    let wedgeCenter: Double
    let wedgeWidth: Double
    /// The wedge and rays fade out as the house replaces them.
    let wedgeOpacity: Double
    let landedClear: Int
    /// 1 while loading; falls to 0 through the tilt, as a found system has no use for the strip.
    let stripPresence: Double
    /// Tightens with the strip leaving, from the loading height to the found one.
    let sceneHeight: CGFloat

    init(
        input: SolarSystemSceneInput, clocks: SolarSystemSceneClocks, camera target: SolarSystemCamera, now: Date
    ) {
        let ease = SolarSystemSceneClocks.ease
        let elapsed = clocks.houseTime(at: now)
        houseTime = input.isFound && elapsed >= 0 ? elapsed : nil
        build = input.isFound ? clocks.build(at: now) : 0
        camera = input.isFound ? .tilting(to: target, progress: ease(build)) : .overhead
        wedgeOpacity = 1 - min(max((build - 0.35) / 0.3, 0), 1)
        stripPresence = input.isFound ? 1 - ease((build - 0.3) / 0.7) : 1
        sceneHeight = SceneFrame.foundSceneHeight
            + (SceneFrame.loadingHeight - SceneFrame.foundSceneHeight) * stripPresence
        // Once both the wedge and strip have faded out, nothing reads landedClear or wedge geometry.
        guard wedgeOpacity > 0 || stripPresence > 0 else {
            landedClear = 0
            wedgeCenter = 0
            wedgeWidth = 1
            return
        }
        landedClear = input.days.count { $0.type == .clear && clocks.hasLanded($0.day, at: now) }
        if input.isFound, let main = input.groups.max(by: { $0.kilowatts < $1.kilowatts }) {
            wedgeCenter = main.azimuth
        } else {
            wedgeCenter = SolarSystemWedge.center(fittedRange: input.fittedRange, latitude: input.latitude)
        }
        // A replay narrows the wedge as days land, as if the fit weren't known yet.
        let range = clocks.isReplaying ? nil : input.fittedRange
        var width = SolarSystemWedge.width(clearDays: max(landedClear, 1), fittedRange: range)
        if input.isFound {
            // On a find the wedge closes to one direction over 0.8 s.
            let closing = ease(min(build * SolarSystemSceneClocks.buildDuration / 0.8, 1))
            width = width * (1 - closing) + 1
        }
        wedgeWidth = width
    }

    /// The canvas point for a world point, with the compass centered in the scene. Steep drag angles
    /// stand the ring up, so the model scales down just enough to keep its letters inside.
    func projection(width: CGFloat) -> SceneProjection {
        // The letters sit outside the ring; keep them well clear of the strip below.
        let radius = min(width * 0.3, SceneFrame.loadingHeight * 0.36)
        let letterMargin: CGFloat = 8
        let rise = Self.letterRadius * sin(camera.elevation * .pi / 180)
        let fitted = (sceneHeight / 2 - letterMargin) / rise
        return SceneProjection(
            camera: camera, center: CGPoint(x: width / 2, y: sceneHeight / 2),
            scale: min(radius / Self.ringRadius, fitted))
    }

    /// Where a clear day's ray sits within the wedge.
    func rayAzimuth(_ day: String) -> Double {
        wedgeCenter + (SolarSystemSceneClocks.spread(day) - 0.5) * wedgeWidth * 0.9
    }
}
