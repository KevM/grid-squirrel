import PWUsageCore

enum SmartShiftJobMenu {
    struct Item: Equatable, Identifiable {
        let id: String
        let name: String
        let symbol: String
        /// The job's short answer ("Wed at 7:00 PM"); nil when it has none.
        let answer: String?
    }

    static let fallbackTitle = "Smart Shift"
    static let manageTitle = "Manage Jobs"

    /// Items in the home's order, each with its job's `menuLine`.
    static func items(jobs: [LoadProfile], answers: [String: SmartShiftAnswer]) -> [Item] {
        jobs.map { job in
            Item(id: job.id, name: job.name, symbol: JobGlyphs.symbol(for: job), answer: answers[job.id]?.menuLine)
        }
    }

    /// The title when it isn't a menu: the job's name for one job, "Smart Shift" for none; nil for a menu.
    static func plainTitle(jobs: [Item]) -> String? {
        switch jobs.count {
        case 0: fallbackTitle
        case 1: jobs[0].name
        default: nil
        }
    }

    /// The Job on screen: this phone's pick, else the first. It reads the store alone, so a pick whose
    /// Job someone else deleted falls back to the first Job.
    @MainActor
    static func shownJobID(store: LoadProfileStore) -> String? {
        store.selectedProfileID.flatMap { store.profile(id: $0) }?.id ?? store.profiles.first?.id
    }
}
