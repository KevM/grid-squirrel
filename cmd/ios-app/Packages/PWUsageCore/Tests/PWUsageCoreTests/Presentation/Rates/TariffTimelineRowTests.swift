import Foundation
import PWUsageCore
@testable import PWUsagePresentation
import Testing

@Suite("Tariff timeline rows")
struct TariffTimelineRowTests {
    @Test func datesDetermineTheGapAndEditTarget() throws {
        let json = TariffTimelineFixture.json.replacingOccurrences(of: "2025-12-31", with: "2025-09-30")
        let data = try MobileContractDecoder.make().decode(SiteTariffsTimelineResponse.self, from: Data(json.utf8))
        let rows = TariffTimelineRow.rows(in: data)
        #expect(rows.map(\.id) == [2, 1])
        #expect(rows.first?.gap == nil)
        #expect(rows.last?.gap == "Oct 1, 2025 – Dec 31, 2025 · Uses nearest prior plan")
        #expect(rows.first?.details.period == data.periods.first)
        #expect(rows.last?.details.period == data.periods.last)
        #expect(rows.allSatisfy { !$0.canRestore })
    }

    @Test func adjacentPeriodsShowNoGap() throws {
        let data = try MobileContractDecoder.make().decode(
            SiteTariffsTimelineResponse.self, from: Data(TariffTimelineFixture.json.utf8))
        let rows = TariffTimelineRow.rows(in: data)
        #expect(rows.allSatisfy { $0.gap == nil })
        #expect(rows.first?.details.metadataLine.hasSuffix("Edited by you") == true)
        #expect(rows.first?.details.provenance == nil)
    }

    private func imported(choice: TariffSelectionChoiceKind?) -> TariffPeriodPresentation {
        let period = TariffPeriodDTO(
            periodId: 1, tariffId: 2, name: "Residential", version: 1, source: .manual,
            effectiveFrom: "2025-01-01", effectiveTo: nil, isCurrentToday: true,
            updatedBy: TariffUpdatedByDTO(email: "owner@example.com", isCurrentUser: true),
            seasons: [], choiceKind: choice, candidateKind: .aiHandoff
        )
        return TariffPeriodPresentation(period: period, estimates: nil)
    }

    @Test func selectionProvenanceReplacesLegacySuffix() {
        let details = imported(choice: .owner)
        #expect(!details.metadataLine.contains("Edited by"))
        #expect(!details.metadataLine.contains("Imported"))
        #expect(details.provenance == "Imported with AI assistant · Chosen by you")
        #expect(details.notes.isEmpty)
    }

    @Test func legacyImportShowsItsSourceOnce() {
        let details = imported(choice: nil)
        #expect(details.metadataLine.hasSuffix("Imported with AI assistant"))
        #expect(!details.metadataLine.contains("Edited by"))
        #expect(details.provenance == nil)
    }
}
