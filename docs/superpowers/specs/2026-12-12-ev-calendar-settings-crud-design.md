# EV Calendar settings: standard iOS editing, onboarding and charging notifications

Status: draft for approval (2026-12-12). iOS only; no server changes.

## Why

EV charging notifications (`EvChargeNotificationScheduler`) only work once a calendar is linked. Since
#592 the only control is a bell in the Smart Shift toolbar ("Notify me when to plug in"), shown only
for a car job with calendars; Settings has no control at all. The owner's original idea, nudging
frequent Smart Shift visitors, was dropped: without a calendar there is nothing to notify about, so
the control also belongs where calendars are managed.

The EV Calendars screen (`cmd/ios-app/PWUsage/Views/Settings/EvCalendarSettingsView.swift`) is also a
single long `Form`: an always-open add form, rows with an inline toggle and an unconfirmed "Remove
Calendar" button, and no explanation of the feature for someone who has never linked a calendar. The
goal is a screen that feels like a standard iOS list editor, explains itself when empty, and helps
people find their calendar's link.

## Goals

- Standard iOS list editing: **+** in the toolbar to add, tap a row to edit, swipe to delete.
- An empty-state card that explains the feature and prompts the owner to add a calendar.
- In-app, per-provider steps for finding a calendar's .ics link, with a link to each provider's own
  help page.
- A Charging Notifications section that turns notifications on, shows when they're on, and opens iOS
  Settings when they're off, using the same wording as the Smart Shift toolbar bell.
- Check a pasted calendar link right away, on the phone, and show a green check or say what's wrong.
- Fewer buttons: edits save as you go.

## Non-goals

- No server/API changes. The existing `updateEvCalendarSubscription` (label, taggedOnly,
  maxRoundTripMiles) and create/delete calls cover everything.
- No web app changes. The web follow-up (a server check endpoint, because browsers can't fetch
  iCloud/Google feeds across origins, plus web link checking and provider steps) goes in `TODO.md` as
  part of this work.
- No visit-counting nudge on the Smart Shift tab.
- No in-app notifications on/off preference. EV charging notifications are the app's only notifications, so iOS's
  notification permission is the switch.
- No editing of a calendar's link (see Constraints).

## Anti-goals

- Firing the iOS permission prompt automatically (for example, right after adding a calendar). iOS
  allows one prompt, so it must come from a deliberate tap.
- Deleting a calendar without confirmation.
- Provider steps that read like desktop documentation: keep them to 3–4 short steps.

## Constraints

- **Links are write-only.** The server encrypts the feed URL and only returns `urlHost`. Edit can't
  show or change it. The edit screen's footer says: to use a different link, remove this calendar and
  add it again.
- Copy follows `docs/voice-and-terms.md`: title case for navigation titles and buttons, sentence case
  for body and footers.
- iOS CI: `swiftformat --lint` + `swiftlint --strict` clean, zero compiler warnings. Follow
  `cmd/ios-app/AGENTS.md` (file names match the primary type; put logic in testable presentation
  types; folder READMEs where they exist).
- Keep `EvCalendarSyncStatusPresentation` where it is: Smart Shift uses it too.

## Approaches considered (provider instructions)

1. **Steps in the app (chosen).** A "Where Do I Find This Link?" row in the Add sheet opens a provider
   list, each provider with short steps and a link to its official help page. Works offline and fits
   a phone. Risk: steps go stale when a provider changes its menus. The help-page link is the
   fallback.
2. **Links only.** Each provider row opens the provider's help page in Safari. No upkeep, but those
   pages are long and written for desktop.
3. **A web help page.** One page we can fix without an app release, but the owner leaves the app and
   it's another page to keep up.

The owner picked 1.

## Design

### Main screen (`EvCalendarSettingsView`)

```
EV Calendars                          Sync   +
┌──────────────────────────────────────────┐
│ (only when no calendars are linked)      │
│ 🗓  Plan charging around your drives     │
│ Link a calendar and Smart Shift finds    │
│ upcoming trips, works out the miles, and │
│ makes sure the car is charged in time.   │
│            [ Add Calendar ]              │
└──────────────────────────────────────────┘
LINKED CALENDARS            (hidden when empty)
  Personal          ✓ Synced           ›
  icloud.com · Max 400 mi
CHARGING NOTIFICATIONS      (only when ≥1 calendar)
IGNORED PLACES
  Office
  Add Place…
```

- **Toolbar:** a **+** button (`plus`, accessibility label "Add Calendar") opens the Add sheet.
  **Sync** stays as it is, shown only when calendars exist. The screen is also presented as a sheet
  from Smart Shift (`LoadTimingView+Sheets.swift`), where it has a Done button. Keep Done, and fit the
  **+** and Sync buttons alongside it.
- **Load failure:** if loading fails, show the error rather than the empty-state card.
- **Empty state:** while loading with no data, keep a loading row. Once loaded with zero calendars,
  show the card in place of the Linked Calendars section. Its button opens the same Add sheet. Final
  wording is the builder's, following the voice guide.
- **Linked Calendars rows:** a `NavigationLink` to the edit screen. Each row shows the label (or
  `urlHost`), "`host` · Max N mi", and the sync status label/icon from
  `EvCalendarSyncStatusPresentation`. When the status has a `detail` (a problem), show that detail
  under the row so problems stay visible without opening it. No inline toggle or Remove button.
- **Swipe to delete** (`.onDelete` or `.swipeActions` with a destructive Delete) opens a confirmation
  (`confirmationDialog` or alert): "Remove Personal?", body "Smart Shift will stop planning around
  its drives.", with Remove and Cancel buttons. After it's confirmed, call `deleteEvCalendarSubscription`,
  then `refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)`, as today.
- **Errors:** keep one screen-level error message, shown in a footer or row as today. Sheet and edit
  screen errors show inside those screens.

### Add Calendar sheet (new view)

A `NavigationStack` sheet with **Cancel** (leading) and **Add** (trailing; enabled only once the link
check below has passed, with a progress view while saving). The fields are the current ones: label, link
(URL keyboard, no autocapitalization or autocorrection), "Only events with a car #tag" toggle, and
the Max Round Trip stepper (20…1000, step 10, default 400). The current footer copy stays.
A "Where Do I Find This Link?" row pushes the provider list. On success: dismiss, update the list
from the response, and refresh the forecast with `bypassCooldown: true`, as today. On failure: stay
open and show the error inside the sheet.

### Link check (on the phone, no server)

As soon as the link field changes (paste or typing), debounce about 0.5 s, then:

1. **Normalize and apply the server's rules** (mirrors `normalizeCalendarUrl` / `assertFetchableUrl`
   in `cmd/next-app/src/lib/ev-calendar/ics-fetch.ts`): trim whitespace and surrounding `<>"'`, turn
   `webcal://`/`webcals://` into `https://`, then require a valid https URL with no username or
   password. Also catch the common mistake of pasting a provider's web page rather than its feed (for
   example, a `calendar.google.com/calendar/u/…` or `/r` page, or `outlook.live.com/calendar/…`
   without `.ics`). This step is pure and goes in a testable type.
2. **Fetch it** with `URLSession` (ephemeral configuration, no cookies, about a 15 s timeout, stop
   reading past a few MB, follow redirects only to https). Treat it as a calendar when the body,
   after any BOM or whitespace, starts with `BEGIN:VCALENDAR`. Read only as far as needed to confirm
   that, then stop: don't parse, count or keep any events. The body is never stored or logged.
3. **Show the result** as a small trailing icon in the link field, with no text on success (owner's
   choice: people don't need the details, and saying anything about the calendar's contents could feel
   like we're reading it):
   - checking → small spinner
   - ok → green `checkmark.circle.fill` (VoiceOver: "Link works")
   - any failure → orange/red icon plus one short line under the field, so the owner knows what to
     fix. It never mentions the calendar's contents. (Builder's call: a bare red icon wouldn't tell
     anyone what to do.) Lines:
     - web page pasted → "That's the calendar's web page, not its iCal link." plus a nudge to the
       provider steps
     - not https / bad URL / credentials → a short reason matching the server's
     - fetched but not a calendar → "This link didn't return a calendar."
     - network/timeout/HTTP error → "Couldn't reach this link." with a Retry

A changed link cancels any check in flight; only the latest link's result shows. The phone check is
feedback only: the server still validates and syncs on Add, and its error (if any) shows in the sheet.
Inject the fetch behind a small protocol so the result mapping is unit-tested without the network.

### Provider help (new view, data in a testable type)

A list of iCloud, Google Calendar, Outlook and Fastmail. Each pushes a page with 3–4 numbered steps
for getting a public or secret iCal (.ics) link, a note on whether the link is private, and a
"Open <Provider> Help" link to the provider's official page (opened with `openURL`). Keep the
provider data (name, steps, help URL) in a plain value type so a unit test can check every provider
has steps and an https help URL. The builder must check each provider's current steps and help URL
against its live help page, preferring the mobile/web path where one exists. iCloud's page also has
an "Open Calendar" link (`calshow:`, undocumented by Apple), because its steps start in the Calendar
app; nothing opens the Calendars list directly.

The Add sheet's link field shows the system Paste button while empty (one tap, no clipboard
permission prompt; it's greyed out when the clipboard has no text).

Every provider's steps page ends with a large Paste button: someone back from Calendar (or with a
link copied on a computer, through Universal Clipboard) pastes there, and the sheet fills the link
field and pops back to the form. The Add sheet owns the help navigation (`CalendarHelpRoute`) so it
can pop.

### Edit Calendar screen (new view, pushed)

A `Form` with:
- Label text field
- "Only events with a car #tag" toggle
- Max Round Trip stepper (same range)
- Status section: status label, detail, "Last checked …" (reuse the current timestamp formatting)
- Footer: "The calendar link can't be shown or changed. To use a different link, remove this calendar
  and add it again."
- A destructive **Remove Calendar** button with the same confirmation, which pops back on success

Saving: save as you go, with no Save button (owner's choice: fewer buttons).
- The #tag toggle saves immediately.
- The label saves on Return (`onSubmit`) and when leaving the screen.
- Max Round Trip saves when leaving the screen, so ten stepper taps make one update.
- Each save calls `updateEvCalendarSubscription` with all three current values and updates the
  parent list. Skip it if nothing changed. Refresh the forecast (`bypassCooldown: true`) once, when
  leaving the screen, and only if something was saved.
- A failed save shows the error on the parent list (the screen is gone by then) and the list shows the
  server's values.

### Charging Notifications section

Only shown when at least one calendar is linked. It's driven by `coordinator.evNotificationStatus`,
which `syncEvNotificationsIfNeeded` keeps current. Re-read it when the screen appears and when the app
returns to the foreground (so returning from iOS Settings updates it).

It uses the same words and symbols as the Smart Shift toolbar bell (`LoadTimingView.evNotificationButton`,
#592). Pull the bell's status → label/symbol mapping into one shared presentation type and use it in
both places, so the two can't drift:

| Status | Symbol | Label | Settings row |
| --- | --- | --- | --- |
| `.notDetermined` | `bell` | "Notify me when to plug in" | Button **Notify Me When to Plug In** → `coordinator.enableEvChargeNotifications()` |
| `.authorized` / `.provisional` / `.ephemeral` | `bell.fill` | "Charging notifications on" | Plain row, symbol in `Color.emphasis` |
| `.denied` | `bell.slash` | "Charging notifications off" | Row + **Open Settings** button (`UIApplication.openNotificationSettingsURLString`) |

(The toolbar uses the labels for VoiceOver; Settings shows them as text, in title case on the button
per the voice guide.)

Footer for every state: "One alert per charge when a drive on your calendar is within 48 hours,
timed to avoid 10 PM–7 AM." (Builder's call, made in review: the planner moves an alert that would
land in quiet hours to the evening before or to 7 AM, so "an hour before" would often be wrong. This
wording stays true without exposing new constants from `PWUsageCore`.) Get 48 and the quiet hours from
`EvChargeNotificationPlanner` constants (`deadlineHorizonSeconds`, `defaultQuietStartHour`,
`defaultQuietEndHour`) rather than hard-coding them. Unit-test the shared mapping for each state and
the footer.

### Ignored Places

Same pattern: rows are plain text with swipe to delete (no confirmation needed: cheap to re-add, and
nothing is lost). Adding stays inline with an "Add Place" text field and button at the bottom of the
section, since a place is one field and doesn't need a sheet. The current footer copy stays.

## Left to the builder

- File split and view names (one primary type per file). Where shared calendar API calls live (a
  small model/view-model owning `subscriptions`/`ignoredLocations` and the async calls is a good fit,
  so the sheet and edit screen can update the list).
- Exact empty-state copy and icon, within the voice guide.
- The exact download cap, and the exact patterns for spotting a pasted web page.
- Verifying provider steps and help URLs against current provider docs.
- Whether swipe-to-delete uses `.onDelete` or `.swipeActions`.
- Tests: presentation types (notification states, provider data, link check normalization and result mapping, edit save rules) in the app
  test target. Check light and dark mode on the simulator.
