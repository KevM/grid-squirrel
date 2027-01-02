import Foundation

enum TripCardPresentation {
    static func leaveBy(start: Date, departure: Date?, chained: Bool, travelTime: TimeInterval?) -> Date? {
        let drive = chained ? travelTime : departure.map { start.timeIntervalSince($0) }
        guard let drive, drive.isFinite, drive > 0 else { return nil }
        let seconds = start.timeIntervalSince1970 - drive - 5 * 60
        return Date(timeIntervalSince1970: floor(seconds / 60) * 60)
    }

    static func isSwipe(_ translation: CGSize) -> Bool {
        abs(translation.width) > max(36, 2 * abs(translation.height))
    }
}
