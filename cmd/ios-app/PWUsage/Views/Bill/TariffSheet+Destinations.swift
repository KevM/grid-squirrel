import Foundation
import PWUsageCore
import SwiftUI

extension TariffSheet {
    @ViewBuilder
    func modalView(for modal: TariffSheetModal) -> some View {
        switch modal {
        case .effectiveDates(let period):
            EffectiveDatesSheet(period: period) { periodID, patch in
                let updated = try await actions.updatePeriod(periodID, patch)
                model.accept(updated)
            }
        case .estimates(let prompt):
            RateEstimatesSetupSheet(prompt: prompt, utilityName: timeline?.estimates?.utilityName, actions: actions)
        case .rateHistory:
            rateHistorySheet
        case .changePlan, .restore:
            RatePlanChangeFlow.make(
                kind: modal.changeKind, timeline: timeline, actions: actions,
                onEnterManually: { route.activeModal = .editor(.add) }, onApplied: model.selectionApplied
            )
        case .aiHandoff:
            RatePlanAiHandoffSheet(actions: actions.aiHandoff) { model.accept($0) }
        case .fixedComparison(let row):
            FixedComparisonChangeFlow(row: row, timeline: timeline, actions: actions, onApplied: model.selectionApplied)
        case .teslaSync:
            TeslaSyncSheet(actions: actions.teslaSync, currency: timeline?.currency ?? "USD") { model.accept($0) }
        case .billingDay:
            billingDaySheet
        case .editor(let mode):
            RatePlanEditorFlow(
                mode: mode,
                timeZone: timeline.flatMap { TimeZone(identifier: $0.timezone) } ?? .current,
                currency: timeline?.currency ?? "USD",
                takenNames: mode.takenNames(among: timeline?.periods ?? []),
                onCreate: { writeRequest in
                    model.accept(try await actions.createPeriod(writeRequest))
                },
                onUpdate: { periodID, patch in
                    model.accept(try await actions.updatePeriod(periodID, patch))
                },
                selection: timeline?.supportsRatePlanSelection == true ? actions.selection : nil,
                onApplied: model.selectionApplied
            )
        }
    }

    private var rateHistorySheet: some View {
        RatePlanHistorySheet(
            // Opens from the loaded timeline (the Find button lives on it), so its reference periods are there.
            teslaPlanName: timeline?.teslaSync.latestTariffName, currency: timeline?.currency ?? "USD",
            referencePeriods: timeline?.referencePeriods ?? [],
            load: { try await actions.loadRateHistory() },
            save: { model.accept(try await actions.saveRateHistory($0)) }
        )
    }
}
