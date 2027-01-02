import Foundation

/// Where to find a calendar's iCal (.ics) link, per provider. Checked against each provider's help page
/// on 2026-12-12; the help link is the fallback when a provider changes its menus.
struct CalendarProviderGuide: Identifiable, Equatable {
    /// An app on the phone where the steps start.
    struct App: Equatable {
        let title: String
        let url: URL
    }

    let id: String
    let name: String
    /// Where this provider serves its iCal links. A subdomain counts.
    let feedHosts: [String]
    let steps: [String]
    let privacyNote: String
    let helpURL: URL
    var app: App?

    /// The provider people know behind a feed's host, or the host itself when it isn't one of these.
    static func name(forHost host: String) -> String {
        let host = host.lowercased()
        let match = all.first { guide in
            guide.feedHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
        }
        return match?.name ?? host
    }

    static let all: [CalendarProviderGuide] = [
        CalendarProviderGuide(
            id: "icloud", name: "iCloud",
            feedHosts: ["icloud.com"],
            steps: [
                "In the Calendar app, tap Calendars, then tap the info button next to the calendar.",
                "Turn on Public Calendar.",
                "Tap Share Link, then Copy.",
                "On a computer, you can do the same at icloud.com/calendar: open Calendar Information, "
                    + "turn on Public Calendar and select Copy."
            ],
            privacyNote: "Anyone with a public calendar link can see its events.",
            helpURL: link("https://support.apple.com/guide/icloud/share-a-calendar-mm6b1a9479/icloud"),
            // `calshow:` opens the Calendar app. Apple doesn't document it, and nothing opens its
            // Calendars list directly, so the first step says where to tap.
            app: App(title: "Open Calendar", url: link("calshow:"))
        ),
        CalendarProviderGuide(
            id: "google", name: "Google Calendar",
            feedHosts: ["calendar.google.com"],
            steps: [
                "On a computer, open Google Calendar and choose Settings from the gear menu.",
                "Under Settings for my calendars, click the calendar's name.",
                "Click Integrate calendar.",
                "Copy the Secret address in iCal format."
            ],
            privacyNote: "The secret address is private. If it's ever shared by mistake, "
                + "click Reset in the same place.",
            helpURL: link("https://support.google.com/calendar/answer/37648")
        ),
        CalendarProviderGuide(
            id: "outlook", name: "Outlook",
            feedHosts: ["outlook.live.com", "outlook.office.com", "outlook.office365.com"],
            steps: [
                "In Outlook on the web, open Calendar, then Settings.",
                "Select Shared calendars.",
                "Under Publish a calendar, choose the calendar and how much detail to show, then select Publish.",
                "Copy the ICS link."
            ],
            privacyNote: "Anyone with a published calendar's link can see it. Unpublish it to stop sharing.",
            helpURL: link("https://support.microsoft.com/office/"
                + "share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5")
        ),
        CalendarProviderGuide(
            id: "fastmail", name: "Fastmail",
            feedHosts: ["user.fm", "fastmail.com"],
            steps: [
                "Open Settings, then Calendars, and select the calendar to edit it.",
                "Under Publish, turn on Full event details.",
                "Copy the link, then click Save to make it active."
            ],
            privacyNote: "The link can't be guessed, but anyone who has it can see the calendar. "
                + "Use Reset URL if it's shared by mistake.",
            helpURL: link("https://www.fastmail.help/hc/en-us/articles/"
                + "360060590793-Calendar-sharing-via-public-URL")
        )
    ]

    private static func link(_ string: String) -> URL {
        guard let url = URL(string: string) else { preconditionFailure("Bad link: \(string)") }
        return url
    }
}
