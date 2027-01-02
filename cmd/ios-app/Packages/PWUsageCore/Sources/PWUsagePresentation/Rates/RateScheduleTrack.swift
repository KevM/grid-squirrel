import Foundation
import PWUsageCore

/// The list and the drag track must expose the same editable boundaries.
struct RateScheduleTrack {
    let windows: [DayPeriodDraft]
    let isEditable: Bool

    init(season: SeasonDraft, group: ScheduleDayGroup) {
        isEditable = group == .weekdays || !season.sameScheduleAsWeekdays
        windows = group == .weekdays || season.sameScheduleAsWeekdays ? season.weekdayWindows : season.weekendWindows
    }

    var canAdd: Bool { isEditable && windows.contains { $0.slotDuration >= 2 } }
    var canRemove: Bool { isEditable && windows.count > 1 }

    func canMove(_ index: Int) -> Bool {
        isEditable && windows.indices.contains(index) && (windows.count == 1 || index < windows.count - 1)
    }

    func boundarySlot(after index: Int) -> Int {
        let end = windows[index].endSlot
        return end == 48 ? 0 : end
    }

    static func slot(at fraction: Double) -> Int {
        let snapped = Int((min(1, max(0, fraction)) * 48).rounded())
        return min(47, max(1, snapped))
    }

    func period(at slot: Int) -> TariffPeriodName? {
        windows.first { window in
            if window.isAllDay { return true }
            if window.startSlot < window.endSlot { return slot >= window.startSlot && slot < window.endSlot }
            return slot >= window.startSlot || slot < window.endSlot
        }?.touName
    }
}

enum RateSeasonTrack {
    static func month(at row: Double) -> Int {
        Int(min(11, max(0, row)).rounded()) + 1
    }

    static func owner(of month: Int, in seasons: [SeasonDraft]) -> Int {
        seasons.firstIndex { season in
            if season.fromMonth <= season.toMonth { return (season.fromMonth ... season.toMonth).contains(month) }
            return month >= season.fromMonth || month <= season.toMonth
        } ?? 0
    }

    static func nextStart(after index: Int, in seasons: [SeasonDraft]) -> Int? {
        guard seasons.indices.contains(index), seasons.count > 1 else { return nil }
        return seasons[(index + 1) % seasons.count].fromMonth
    }
}
