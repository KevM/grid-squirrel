import Foundation

/// Why a pasted calendar link can't be used. The lines never mention the calendar's contents.
public enum CalendarLinkProblem: Error, Equatable, Sendable {
    case invalid
    case notHTTPS
    case credentials
    case webPage
    case notCalendar
    case unreachable
}

/// The phone's half of checking a calendar link. `normalize` mirrors the server's
/// `normalizeCalendarUrl` (cmd/next-app/src/lib/ev-calendar/ics-fetch.ts), so the phone never
/// approves a link the server would reject. The app owns the fetch and the user-facing lines.
public enum CalendarLinkRules {
    /// Enough of the feed to see `BEGIN:VCALENDAR`; nothing past that is read.
    public static let maxPrefixBytes = 4096

    public static func normalize(_ input: String) -> Result<URL, CalendarLinkProblem> {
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

    /// Whether a feed starts with `BEGIN:VCALENDAR` (after a BOM or whitespace, any case).
    public static func isCalendar(_ prefix: Data) -> Bool {
        let bom: [UInt8] = [0xEF, 0xBB, 0xBF]
        let whitespace: Set<UInt8> = [0x20, 0x09, 0x0A, 0x0D]
        var bytes = prefix[...]
        if bytes.starts(with: bom) { bytes = bytes.dropFirst(bom.count) }
        let start = bytes.drop { whitespace.contains($0) }
        let marker: [UInt8] = Array("BEGIN:VCALENDAR".utf8)
        guard start.count >= marker.count else { return false }
        for (byte, expected) in zip(start, marker) where uppercased(byte) != expected {
            return false
        }
        return true
    }

    /// ASCII only: the marker has no other letters.
    private static func uppercased(_ byte: UInt8) -> UInt8 {
        let lowercase: ClosedRange<UInt8> = 0x61 ... 0x7A
        return lowercase.contains(byte) ? byte - 0x20 : byte
    }
}
