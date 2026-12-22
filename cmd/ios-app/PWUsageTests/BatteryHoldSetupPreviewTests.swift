import Foundation
@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@Suite("Battery Saver setup preview")
struct BatteryHoldSetupPreviewTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("Automatic proposals can match charge without sending an explicit choice",
          arguments: [(67.0, 67), (67.9, 67), (83, 80), (95, 100), (100, 100)])
    func automatic(percent: Double, target: Int) throws {
        let charge = try #require(BatteryHoldCharge(percent, takenAt: now, now: now))
        let preview = try #require(BatteryHoldSetupPreview(charge: charge, requiresChoice: false, selection: 100))
        #expect(preview.charge.percent == percent)
        #expect(preview.target == target)
        #expect(preview.reserveChoice == nil)
    }

    @Test("Gauge and command follow both local and server-requested choices", arguments: [80, 100])
    func selection(_ selection: Int) throws {
        for percent in [90.0, 74.0] {
            let charge = try #require(BatteryHoldCharge(percent, takenAt: now, now: now))
            let preview = try #require(BatteryHoldSetupPreview(
                charge: charge, requiresChoice: percent == 74, selection: selection))
            #expect(preview.target == selection)
            #expect(preview.reserveChoice == selection)
        }
    }

    @Test("Missing, invalid, future and expired charge never enter the preview")
    func unavailable() {
        let expired = now.addingTimeInterval(-MobileLivePowerResponse.stateOfChargeMaximumAge - 1)
        #expect(BatteryHoldCharge(67, takenAt: expired, now: now) == nil)
        #expect(BatteryHoldCharge(67, takenAt: now.addingTimeInterval(1), now: now) == nil)
        #expect(BatteryHoldCharge(67, takenAt: nil, now: now) == nil)
        #expect(BatteryHoldCharge(nil, takenAt: now, now: now) == nil)
        #expect(BatteryHoldCharge(101, takenAt: now, now: now) == nil)
    }

    @MainActor
    @Test("Narrow summaries grow vertically for accessibility text")
    func narrowSummary() throws {
        let charge = try #require(BatteryHoldCharge(67, takenAt: now, now: now))
        let proposal = BatteryHoldSetupPreview(charge: charge, requiresChoice: false, selection: 100)
        for preview in [proposal, nil] {
            func size(_ type: DynamicTypeSize) throws -> CGSize {
                let renderer = ImageRenderer(content: BatteryHoldReserveSummary(preview: preview)
                    .environment(\.dynamicTypeSize, type))
                renderer.proposedSize = ProposedViewSize(width: 240, height: nil)
                return try #require(renderer.uiImage?.size)
            }
            let standard = try size(.large)
            let large = try size(.accessibility3)
            #expect(large.width <= 240)
            #expect(large.height > standard.height)
        }
    }
}
