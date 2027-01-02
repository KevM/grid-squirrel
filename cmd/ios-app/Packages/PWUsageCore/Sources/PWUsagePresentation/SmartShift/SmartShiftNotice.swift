import Foundation
import PWUsageCore

/// The one thing above the answer that needs attention, if anything. At most one shows, in this order.
enum SmartShiftNotice: Equatable {
    /// Saved data is out of date, or the plan couldn't be refreshed.
    case outOfDate
    /// What's wrong with a calendar, with a button to its settings.
    case calendarProblem(String)
    case detectedCharge(EvDetectedChargePrompt)

    static func first(isOutOfDate: Bool, forecast: EvCalendarForecast?, detected: EvDetectedChargePrompt?) -> Self? {
        if isOutOfDate { return .outOfDate }
        // Trip counts and calendar advice belong in EV Calendars. Only problems interrupt the charging answer.
        if let problem = forecast?.subscriptions
            .map({ EvCalendarSyncStatusPresentation.summary(for: $0.lastStatus) })
            .first(where: \.isProblem) {
            return .calendarProblem(problem.label)
        }
        if let detected { return .detectedCharge(detected) }
        return nil
    }

    /// A car's plan couldn't be refreshed: the request failed, or a later refresh did after one loaded.
    static func isOutOfDate(state: EvForecastState, refreshFailed: Bool) -> Bool {
        switch state {
        case .failed: true
        case .loaded: refreshFailed
        case .waiting, .unsupported: false
        }
    }

    static let outOfDateText = "This may be out of date. We couldn't refresh it just now."
    static let settingsTitle = "Settings"

    static func detectedChargeCopy(_ prompt: EvDetectedChargePrompt) -> SmartShiftDetectedChargeCopy {
        func percent(_ value: Double) -> String { "about \(Int(value.rounded()))%" }
        if prompt.candidates.count > 1 {
            return SmartShiftDetectedChargeCopy(
                title: "Which car did you just charge?",
                choices: prompt.candidates.map {
                    .init(label: "\($0.vehicleName), \(percent($0.estimatedSocPct))", candidate: $0)
                },
                dismissLabel: "Neither")
        }
        let candidate = prompt.candidates.first ?? EvDetectedChargeCandidate(
            vehicleJobId: prompt.vehicleJobId, vehicleName: prompt.vehicleName,
            estimatedSocPct: prompt.estimatedSocPct)
        return SmartShiftDetectedChargeCopy(
            title: "Did you just charge your \(candidate.vehicleName)?",
            choices: [.init(label: "Yes, \(percent(candidate.estimatedSocPct))", candidate: candidate)],
            dismissLabel: "No")
    }
}

/// The detected-charge question and its answers. One car asks "Did you just charge your Ioniq 5?"; more
/// than one asks which.
struct SmartShiftDetectedChargeCopy: Equatable {
    struct Choice: Equatable {
        let label: String
        let candidate: EvDetectedChargeCandidate
    }

    let title: String
    let choices: [Choice]
    let dismissLabel: String
}
