import Foundation
import PWUsageCore
import Testing

@Suite("Calendar link rules")
struct CalendarLinkRulesTests {
    private func normalized(_ input: String) -> String? {
        try? CalendarLinkRules.normalize(input).get().absoluteString
    }

    private func problem(_ input: String) -> CalendarLinkProblem? {
        if case .failure(let problem) = CalendarLinkRules.normalize(input) { return problem }
        return nil
    }

    @Test("Normalizes pasted links the way the server does")
    func normalizesLikeServer() {
        #expect(normalized("  <webcal://p1-caldav.icloud.com/published/2/abc> ")
            == "https://p1-caldav.icloud.com/published/2/abc")
        #expect(normalized("webcals://x.com/a.ics") == "https://x.com/a.ics")
        #expect(normalized("\"'https://x.com/a.ics'\"") == "https://x.com/a.ics")
        #expect(normalized("WEBCAL://x.com/a.ics") == "https://x.com/a.ics")
    }

    @Test("Rejects what the server would reject")
    func rejectsLikeServer() {
        #expect(problem("http://x.com/a.ics") == .notHTTPS)
        #expect(problem("https://u:p@x.com/a.ics") == .credentials)
        #expect(problem("not a link") == .invalid)
        #expect(problem("https://") == .invalid)
    }

    @Test("Spots a provider's web page pasted in place of its feed")
    func spotsWebPages() {
        for page in [
            "https://calendar.google.com/calendar/u/0/r",
            "https://calendar.google.com/calendar/r/settings/calendar/abc",
            "https://outlook.live.com/calendar/0/view/month",
            "https://outlook.office.com/calendar/view/week",
            "https://www.icloud.com/calendar/",
            "https://app.fastmail.com/calendar/"
        ] {
            #expect(problem(page) == .webPage, "\(page)")
        }
        for feed in [
            "https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-123/basic.ics",
            "https://outlook.office365.com/owa/calendar/abc/def/calendar.ics",
            "https://user.fm/calendar/v1-abc/Personal.ics"
        ] {
            #expect(problem(feed) == nil, "\(feed)")
        }
    }

    @Test("Recognizes a calendar from the start of the feed")
    func detectsCalendarPrefix() {
        #expect(CalendarLinkRules.isCalendar(Data("BEGIN:VCALENDAR\r\n".utf8)))
        #expect(CalendarLinkRules.isCalendar(Data([0xEF, 0xBB, 0xBF]) + Data("BEGIN:VCALENDAR".utf8)))
        #expect(CalendarLinkRules.isCalendar(Data(" \r\n\tBEGIN:VCALENDAR".utf8)))
        #expect(CalendarLinkRules.isCalendar(Data("begin:vcalendar".utf8)))
        #expect(!CalendarLinkRules.isCalendar(Data("<!DOCTYPE html>".utf8)))
        #expect(!CalendarLinkRules.isCalendar(Data()))
    }
}
