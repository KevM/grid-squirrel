import PWUsageCore

extension RatePlanEditorState {
    enum ScheduleEdit {
        case changeType(Int, TariffPeriodName)
        case moveBoundary(after: Int, slot: Int)
        case add
        case remove(Int)
    }

    func season(at index: Int) -> SeasonDraft? {
        guard draft.seasons.indices.contains(index) else { return nil }
        return draft.seasons[index]
    }

    func renameSeason(at index: Int, to name: String) {
        guard draft.seasons.indices.contains(index) else { return }
        draft.seasons[index].name = name
    }

    /// Dragging across December can produce slots outside the calendar year.
    func moveSeasonBoundary(after index: Int, month: Int) -> Int {
        let normalized = ((month - 1) % 12 + 12) % 12 + 1
        draft.moveSeasonBoundary(afterIndex: index, toStartMonth: normalized)
        return normalized
    }

    /// A binding can outlive its season when the editor navigates back.
    @discardableResult
    func apply(_ edit: ScheduleEdit, season index: Int, group: ScheduleDayGroup) -> Bool {
        guard draft.seasons.indices.contains(index) else { return false }
        let weekday = group == .weekdays
        switch edit {
        case let .changeType(period, name):
            draft.seasons[index].setPeriodType(at: period, to: name, isWeekday: weekday)
        case let .moveBoundary(period, slot):
            draft.seasons[index].movePeriodBoundary(afterIndex: period, toSlot: slot, isWeekday: weekday)
        case .add:
            draft.seasons[index].addTimePeriod(isWeekday: weekday)
        case .remove(let period):
            draft.seasons[index].removeTimePeriod(at: period, isWeekday: weekday)
        }
        return true
    }
}
