@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
struct BillPlannedEvCardTests {
    private func funding(grid: Double, cushion: Double) -> String {
        BillPlannedEvCard(summary: EvCalendarBillSummary(
            hasPlannedCharges: true, totalPlannedWallKwh: grid + cushion,
            totalEstimatedCost: 6.30, totalExportCushionKwh: cushion,
            totalGridKwh: grid, currencyCode: "USD"
        )).impactSummary
    }

    @Test("The bill cannot infer a rate period from grid energy")
    func gridPricing() {
        #expect(funding(grid: 14, cushion: 0) == "priced at grid rates")
    }

    @Test("A tenth of a kWh still counts toward the funding split")
    func smallContributions() {
        #expect(funding(grid: 0, cushion: 0.1) == "covered by your export cushion")
        for text in [funding(grid: 0.1, cushion: 14), funding(grid: 14, cushion: 0.1)] {
            #expect(text.contains("export cushion"))
            #expect(text.contains("from grid"))
        }
    }
}
