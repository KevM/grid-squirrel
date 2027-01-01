import ActivityKit
import Foundation

extension BatteryHoldActivityAttributes: ActivityAttributes {
    var canDisplay: Bool {
        canDisplay(using: OfflineAccessFile.shared?.read(), at: Date())
    }
}
