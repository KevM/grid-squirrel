import Foundation

/// Why a pasted calendar link can't be used. The lines never mention the calendar's contents.
enum CalendarLinkProblem: Error, Equatable {
    case invalid
    case notHTTPS
    case credentials
    case webPage
    case notCalendar
    case unreachable
}

/// The phone's half of checking a calendar link. `normalize` mirrors the server's
/// `normalizeCalendarUrl` (cmd/next-app/src/lib/ev-calendar/ics-fetch.ts), so the phone never
/// approves a link the server would reject.
enum CalendarLinkRules {
    /// Enough of the feed to see `BEGIN:VCALENDAR`; nothing past that is read.
    static let maxPrefixBytes = 4096

    static func normalize(_ input: String) -> Result<URL, CalendarLinkProblem> {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        text = String(text.drop { "<\"'".contains($0) })
        while let last = text.last, ">\"'".contains(last) { text.removeLast() }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = text.range(of: "^webcals?://", options: [.regularExpression, .caseInsensitive]) {
            text.replaceSubrange(range, with: "https://")
        }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              let host = url.host(), !host.isEmpty
        else { return .failure(.invalid) }
        guard scheme == "https" else { return .failure(.notHTTPS) }
        guard url.user() == nil, url.password() == nil else { return .failure(.credentials) }
        if isProviderWebPage(host: host.lowercased(), path: url.path()) { return .failure(.webPage) }
        return .success(url)
    }

    /// Calendar web apps people copy from the address bar instead of copying the iCal link.
    private static func isProviderWebPage(host: String, path: String) -> Bool {
        let path = path.lowercased()
        switch host {
        case "calendar.google.com":
            return !path.contains("/ical/")
        case "outlook.live.com", "outlook.office.com", "outlook.office365.com":
            return !path.hasSuffix(".ics")
        case "www.icloud.com", "icloud.com", "app.fastmail.com":
            return path.hasPrefix("/calendar")
        default:
            return false
        }
    }

    static func isCalendar(_ prefix: Data) -> Bool {
        var bytes = prefix[...]
        if bytes.starts(with: [0xEF, 0xBB, 0xBF]) { bytes = bytes.dropFirst(3) }
        let start = bytes.drop { [0x20, 0x09, 0x0A, 0x0D].contains($0) }
        let marker = Array("BEGIN:VCALENDAR".utf8)
        guard start.count >= marker.count else { return false }
        return zip(start.prefix(marker.count), marker).allSatisfy { byte, expected in
            byte == expected || ((0x41 ... 0x5A).contains(expected) && byte == expected + 0x20)
        }
    }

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
