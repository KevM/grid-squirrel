import Foundation
import PWUsageCore

/// What the tab bar's banner shows: the story of the Solar System screen in miniature.
struct SolarSystemBannerModel: Equatable {
    enum Mode: Equatable { case loading, needsLocation, found }

    let title = "Found your solar system"
    let inlineTitle = "Solar system found"

    let mode: Mode
    let countText: String
    /// Every stored day with its pass type, oldest first; new ones glide in along the track.
    let days: [SiteHistoryStatus.Day]
    /// Waiting out a Tesla limit or a backoff: the dots stop and the compass dims.
    let isPaused: Bool
    let fittedRange: [Double]?
    let latitude: Double?
    let accessibilityLabel: String
    /// "8.8 kW · facing south-southwest" once found.
    let detailText: String
    /// The largest panel group's direction, once found.
    private let foundAzimuth: Double?

    init(presentation: SiteHistoryPresentation, status: SiteHistoryStatus?) {
        let found = status?.isRevealOwed == true ? status?.layout : nil
        mode = if found != nil {
            .found
        } else {
            presentation.phase == .needsLocation ? .needsLocation : .loading
        }
        countText = SiteHistoryPresentation.days(presentation.downloadedDays)
        days = status?.days ?? []
        isPaused = presentation.phase == .waiting
        if case .fitted(let range)? = status?.wedge { fittedRange = range } else { fittedRange = nil }
        latitude = status?.latitude
        foundAzimuth = found?.planes.max(by: { $0.dcKwp < $1.dcKwp })?.azimuth
        detailText = found.map(Self.detail) ?? ""
        accessibilityLabel = switch mode {
        case .needsLocation: "Add your location to find your solar system"
        case .loading: presentation.accessibilitySummary
        case .found: "Found your solar system. " + (found.map(SiteHistoryPresentation.describe) ?? "")
        }
    }

    private static func detail(_ layout: SolarLayout) -> String {
        let total = layout.planes.reduce(0) { $0 + $1.dcKwp }
        let size = "\(total.formatted(.number.precision(.fractionLength(1)))) kW"
        guard let main = layout.planes.max(by: { $0.dcKwp < $1.dcKwp }) else { return size }
        return "\(size) · facing \(SolarSystemCompass.name(main.azimuth))"
    }

    var wedgeCenter: Double {
        foundAzimuth ?? SolarSystemWedge.center(fittedRange: fittedRange, latitude: latitude)
    }
}

/// The banner prototype's motion: each newly downloaded day glides along the track from the right
/// over 0.9 s, in threes 1.1 s apart; at a pass the clear ones arc into the compass over 0.7 s.
/// The first observation records nothing, so the banner appearing replays nothing.
struct SolarSystemBannerClocks: Equatable {
    static let glideDuration = 0.9
    static let arcDuration = 0.7
    static let groupSpacing = 1.1
    static let stagger = 0.12

    private(set) var glides: [String: Date] = [:]
    private(set) var arcs: [String: Date] = [:]
    private var known: Set<String>?
    private var knownClear: Set<String> = []

    mutating func observe(days: [SiteHistoryStatus.Day], now: Date) {
        let ids = Set(days.map(\.day))
        let clear = Set(days.filter { $0.type == .clear }.map(\.day))
        if let known {
            for (index, day) in ids.subtracting(known).sorted(by: >).prefix(30).enumerated() {
                glides[day] = now.addingTimeInterval(
                    Double(index / 3) * Self.groupSpacing + Double(index % 3) * Self.stagger)
            }
            for (index, day) in clear.subtracting(knownClear).sorted().enumerated() {
                let arrived = glides[day].map { $0.addingTimeInterval(Self.glideDuration) } ?? now
                arcs[day] = max(arrived, now).addingTimeInterval(Double(min(index, 12)) * 0.05)
            }
        }
        known = ids
        knownClear = clear
        glides = glides.filter { now.timeIntervalSince($0.value) < 60 }
        arcs = arcs.filter { now.timeIntervalSince($0.value) < 60 }
    }

    /// 0..<1 while a day glides along the track; nil before and after.
    func glide(_ day: String, at now: Date) -> Double? {
        Self.running(glides[day], over: Self.glideDuration, at: now)
    }

    /// 0..<1 while a clear day arcs into the compass; nil before and after.
    func arc(_ day: String, at now: Date) -> Double? {
        Self.running(arcs[day], over: Self.arcDuration, at: now)
    }

    /// Clear days that have reached the compass (or never needed to travel).
    func landed(_ days: [SiteHistoryStatus.Day], at now: Date) -> Int {
        days.count { day in day.type == .clear && arcs[day.day].map { now >= $0 + Self.arcDuration } ?? true }
    }

    /// When the last scheduled glide or arc finishes; nil when nothing was ever scheduled.
    var motionEnd: Date? {
        let ends = glides.values.map { $0 + Self.glideDuration } + arcs.values.map { $0 + Self.arcDuration }
        return ends.max()
    }

    func isAnimating(at now: Date) -> Bool {
        motionEnd.map { now < $0 } ?? false
    }

    private static func running(_ start: Date?, over duration: Double, at now: Date) -> Double? {
        guard let start, now >= start else { return nil }
        let progress = now.timeIntervalSince(start) / duration
        return progress < 1 ? progress : nil
    }
}
