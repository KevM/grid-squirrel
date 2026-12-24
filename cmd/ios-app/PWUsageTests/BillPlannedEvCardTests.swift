@testable import PWUsage
import PWUsageCore
import SwiftUI
import Testing

@MainActor
struct BillPlannedEvCardTests {
    private func card(grid: Double, cushion: Double) -> BillPlannedEvCard {
        BillPlannedEvCard(summary: EvCalendarBillSummary(
            hasPlannedCharges: true, totalPlannedWallKwh: grid + cushion,
            totalEstimatedCost: 6.30, totalExportCushionKwh: cushion,
            totalGridKwh: grid, currencyCode: "USD"
        ))
    }

    @Test("Collapsed charging shows whole kWh and hides the funding split")
    func collapsedSummary() throws {
        func render(grid: Double, cushion: Double) throws -> Data {
            let view = card(grid: grid, cushion: cushion).frame(width: 335)
            return try #require(ImageRenderer(content: view).uiImage?.pngData())
        }

        let whole = try render(grid: 72, cushion: 0)
        let mixed = try render(grid: 49.5, cushion: 22.3)
        let smaller = try render(grid: 71, cushion: 0)
        #expect(mixed == whole)
        #expect(smaller != whole)
    }
}
