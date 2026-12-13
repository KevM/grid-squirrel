import PWUsageCore

/// The one short line the Add sheet shows for a link problem. It never mentions the calendar's contents.
extension CalendarLinkRules {
    static func message(for problem: CalendarLinkProblem) -> String {
        switch problem {
        case .invalid: "That doesn't look like a link."
        case .notHTTPS: "Use the https or webcal link."
        case .credentials: "Use a link without a username or password."
        case .webPage: "That's the calendar's web page, not its iCal link."
        case .notCalendar: "This link didn't return a calendar."
        case .unreachable: "Couldn't reach this link."
        }
    }
}
