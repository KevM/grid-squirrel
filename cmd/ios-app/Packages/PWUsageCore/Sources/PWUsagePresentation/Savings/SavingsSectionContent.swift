import PWUsageCore

enum SavingsSectionContent {
    case report(SavingsPeriods, server: Bool)
    case message(String, showPlans: Bool)

    init(_ state: SavingsState) {
        switch state {
        case .ready(let report):
            self = .report(SavingsPeriods(year: report.year, lifetime: report.lifetime), server: false)
        case .server(let report):
            self = .report(SavingsPeriods(year: report.year, lifetime: report.lifetime), server: true)
        case .notReady(let reason):
            self = switch reason {
            case .serverPending: .message("Calculating Savings…", showPlans: false)
            case .serverUnavailable: .message("Savings are temporarily unavailable.", showPlans: false)
            case .repricing: .message("Savings are updating after a rate plan change.", showPlans: false)
            case .noReferencePlan: .message(SavingsPresentation.solarSetupPrompt, showPlans: true)
            case .flowsMissing: .message("Savings will appear once energy history is available.", showPlans: true)
            case .noTimeline: .message("Add a rate plan to calculate savings.", showPlans: false)
            }
        }
    }
}

struct SavingsPeriods {
    let year: SavingsFigures?
    let lifetime: SavingsFigures?
    let showPlans: Bool
    var isEmpty: Bool { year == nil && lifetime == nil }

    init(year: SavingsFigures, lifetime: SavingsFigures) {
        self.year = year.daysWithData > 0 ? year : nil
        self.lifetime = SavingsPresentation.showsCard(lifetime) ? lifetime : nil
        showPlans = !SavingsPresentation.caveats(lifetime).contains { $0.id == "fixed" }
    }
}
