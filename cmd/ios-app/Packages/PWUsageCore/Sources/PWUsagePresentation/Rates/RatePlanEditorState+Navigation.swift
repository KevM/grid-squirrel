import PWUsageCore

enum ScheduleDayGroup: String, Hashable, CaseIterable, Sendable {
    case weekdays
    case weekends

    var label: String {
        switch self {
        case .weekdays: "Weekdays (Mon – Fri)"
        case .weekends: "Weekends (Sat – Sun)"
        }
    }
}

enum RatePlanEditorRoute: Hashable, Sendable {
    case seasons(isWizard: Bool)
    case schedule(seasonIndex: Int, initialDayGroup: ScheduleDayGroup, isWizard: Bool)
    case pricing(seasonIndex: Int, isWizard: Bool)
    /// The server's review of the change, shown before anything is saved.
    case review
}

extension RatePlanEditorState {
    func finishStep(from route: RatePlanEditorRoute) {
        switch route {
        case .review:
            path.removeAll { $0 == .review }
        case .seasons(let isWizard):
            if isWizard {
                path.append(.schedule(seasonIndex: 0, initialDayGroup: .weekdays, isWizard: true))
            } else {
                path = []
            }
        case .schedule(let seasonIndex, _, let isWizard):
            if isWizard {
                path.append(.pricing(seasonIndex: seasonIndex, isWizard: true))
            } else {
                path = []
            }
        case .pricing(let seasonIndex, let isWizard):
            if isWizard, let next = draft.prepareNextSeason(after: seasonIndex) {
                path.append(.schedule(seasonIndex: next, initialDayGroup: .weekdays, isWizard: true))
            } else {
                path = []
            }
        }
    }

    func openSeasons() {
        path = [.seasons(isWizard: false)]
    }

    func openSchedule(seasonIndex: Int, dayGroup: ScheduleDayGroup = .weekdays) {
        path = [.schedule(seasonIndex: seasonIndex, initialDayGroup: dayGroup, isWizard: false)]
    }

    func openPricing(seasonIndex: Int) {
        path = [.pricing(seasonIndex: seasonIndex, isWizard: false)]
    }
}
