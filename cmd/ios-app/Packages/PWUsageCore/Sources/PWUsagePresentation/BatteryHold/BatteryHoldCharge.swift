import Foundation
import PWUsageCore

struct BatteryHoldCharge {
    let percent: Double
    let takenAt: Date

    init?(_ reported: Double?, takenAt: Date?, now: Date) {
        guard let takenAt, let percent = MobileLivePowerResponse.validatedStateOfCharge(
            reported, takenAt: takenAt, now: now
        ) else { return nil }
        self.percent = percent
        self.takenAt = takenAt
    }
}
