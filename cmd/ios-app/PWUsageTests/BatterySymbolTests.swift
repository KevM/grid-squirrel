import Foundation
@testable import PWUsage
import Testing
import UIKit

struct BatterySymbolTests {
    @Test("Every battery symbol is a real SF Symbol, charging or not")
    func batterySymbolsResolve() {
        // SF Symbols has a bolt only on the full battery; a missing name draws nothing.
        for charge in stride(from: 0.0, through: 100.0, by: 1.0) {
            for watts in [-900.0, 0.0, 900.0] {
                let name = DashboardPresentation.batterySymbol(powerWatts: watts, stateOfCharge: charge)
                #expect(UIImage(systemName: name) != nil, "\(name) does not exist")
            }
        }
    }
}
