# EV Calendar Settings Editing and Charging Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild iOS Settings › EV Calendars as a standard list editor (+ to add, tap to edit,
swipe to delete) with an empty-state card, an on-phone link check, per-provider link steps, and a
Charging Notifications section.

**Architecture:** The logic moves into testable `@Observable` models and pure presentation types
under `State/EvCalendar/` and `Views/Settings/`. SwiftUI views stay thin. The model talks to a new
narrow `EvCalendarSettingsAPI` protocol, which `EvCalendarAPI` refines, so no conformer changes. No
server or core-package changes.

**Tech Stack:** Swift 6, SwiftUI (iOS 26 SDK), Observation, Swift Testing, UserNotifications,
URLSession.

**Spec:** `docs/superpowers/specs/2026-12-12-ev-calendar-settings-crud-design.md`

## Global Constraints

- iOS only. No server, web, or `PWUsageCore` changes.
- CI gates: `./lint.sh` (swiftformat --lint + swiftlint --strict) clean, **zero compiler warnings**.
  Fix any warning you see, including pre-existing ones.
- File names are `UpperCamelCase` and match the primary type. New sources need no project edit:
  `run-tests.sh` regenerates the project from `project.yml` globs.
- Copy follows `docs/voice-and-terms.md`: title case for navigation titles and buttons, sentence case
  for body, footers and VoiceOver.
- Tests: `./run-tests.sh --quick <SuiteStructName>` to iterate. Cap runs with
  `PWUSAGE_TEST_TIMEOUT_SECONDS=240`. Run the full `./run-tests.sh` (Debug) before the last commit.
- Commits: conventional messages, `git -c commit.gpgsign=false commit`, ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run git without a leading `cd`.
- Keep `EvCalendarSyncStatusPresentation` (top of `EvCalendarSettingsView.swift`) as is: Smart Shift
  uses it.
- Never log or store a calendar feed's body or full URL.

## Review Focus

1. **Switching homes or leaving mid-request:** the Settings screen is keyed by `.id(site.id)`, so a
   fresh model per site is enough. A late answer after the model is gone does nothing (no crash).
   Covered by model ownership; nothing extra to test.
2. **A fast typist:** the link check must show only the latest link's result. An earlier, slower
   check must never flip the icon to green for an older link. Test in Task 2 (`staleResultIgnored`).
3. **A failed save on leaving the edit screen:** the list must show the server's values, not the
   unsaved ones, and say it failed. Test in Task 1 (`failedUpdateKeepsServerValues`).
4. **Pasting with whitespace, angle brackets or quotes** (common from email and notes): normalizes
   the same way the server does. Test in Task 2 (`normalizesLikeServer`).
5. **Returning from iOS Settings after turning notifications on:** the Charging Notifications section must
   update without leaving the screen. Covered in Task 6 by re-syncing status on `scenePhase == .active`.
   Verify by hand on the simulator.

---

### Task 1: Settings model and narrow API

**Files:**
- Modify: `cmd/ios-app/PWUsage/Networking/PWUsageAPI+EvCalendar.swift` (split protocol)
- Create: `cmd/ios-app/PWUsage/State/EvCalendar/EvCalendarSettingsModel.swift`
- Create: `cmd/ios-app/PWUsageTests/Fixtures/EvCalendarSettingsAPIStub.swift`
- Test: `cmd/ios-app/PWUsageTests/EvCalendarSettingsModelTests.swift`

**Interfaces:**
- Produces:
  ```swift
  @MainActor protocol EvCalendarSettingsAPI: AnyObject {
      // moved verbatim from EvCalendarAPI:
      fetchEvCalendarSubscriptions, createEvCalendarSubscription, updateEvCalendarSubscription,
      deleteEvCalendarSubscription, addEvIgnoredLocation, removeEvIgnoredLocation
  }
  protocol EvCalendarAPI: EvCalendarSettingsAPI { /* the rest, unchanged */ }

  struct EvCalendarFields: Equatable { var label: String; var taggedOnly: Bool; var maxRoundTripMiles: Double
      init(label: String = "", taggedOnly: Bool = false, maxRoundTripMiles: Double = 400)
      init(_ sub: EvCalendarSubscription)
      var normalized: EvCalendarFields  // label trimmed
  }

  @MainActor @Observable final class EvCalendarSettingsModel {
      enum Phase: Equatable { case loading, loaded, failed(String) }
      private(set) var phase: Phase
      private(set) var subscriptions: [EvCalendarSubscription]
      private(set) var ignoredLocations: [EvIgnoredLocation]
      private(set) var errorMessage: String?        // screen-level, latest failure
      private(set) var isSyncing: Bool
      var showsEmptyState: Bool                      // phase == .loaded && subscriptions.isEmpty
      init(siteID: String, api: (any EvCalendarSettingsAPI)?,
           refreshForecast: @escaping @MainActor () async -> Void,
           syncForecast: @escaping @MainActor () async -> Void,
           applyForecast: @escaping @MainActor (EvCalendarForecast) async -> Void)
      func load() async
      func syncNow() async                              // isSyncing; syncForecast(); load()
      func add(url: String, fields: EvCalendarFields) async -> String?   // nil = success, else error text
      func update(_ id: String, to fields: EvCalendarFields) async      // skip if unchanged
      func endEditing() async                           // one refreshForecast() if any update succeeded since last call
      func delete(_ id: String) async
      func addIgnoredPlace(_ text: String) async -> Bool
      func removeIgnoredPlace(_ id: Int) async
  }
  ```

- [ ] **Step 1: Write the failing tests** in `EvCalendarSettingsModelTests` (`@MainActor @Suite("EV calendar settings model")`), using `EvCalendarSettingsAPIStub`. The stub records calls, holds `subscriptions`/`ignored`, and has a `failure: (any Error)?`. Tests:
  - `loadsListAndPlaces`: after `load()`, `phase == .loaded` and both lists match the stub.
  - `loadFailureShowsErrorNotEmptyState`: the stub throws, so `phase` is `.failed(_)` and `showsEmptyState == false`.
  - `emptyStateOnlyWhenLoadedEmpty`: `showsEmptyState` is false while `.loading` and true after loading zero subscriptions.
  - `addSucceedsAndRefreshes`: `add(url: " https://x/a.ics ", fields: .init(label: " Work "))` sends the trimmed url `https://x/a.ics` and label `Work`, returns nil, `subscriptions` equals the response, and `refreshForecast` is called once.
  - `addFailureReturnsMessage`: the stub throws `PWUsageAPIError.requestRejected(statusCode: 400, …)`, so the result is non-nil, `subscriptions` is unchanged and there's no refresh.
  - `updateSkipsUnchanged`: `update(id, to: EvCalendarFields(sub))` makes no API call. Then `endEditing()` makes no refresh.
  - `updatesThenRefreshesOnceOnLeave`: two `update` calls with different values make 2 API calls (each sending all three fields) and 0 refreshes. `endEditing()` makes 1 refresh. A second `endEditing()` makes 0.
  - `failedUpdateKeepsServerValues`: the stub throws on update, so `subscriptions` still has the old values, `errorMessage != nil`, and `endEditing()` makes no refresh.
  - `deleteRemovesAndRefreshes`.
  - `ignoredPlaceAddAppliesForecast`: `addIgnoredPlace("  Office ")` sends `Office`, returns true, updates `ignoredLocations` from the response and calls `applyForecast` when the response has a forecast. Blank text returns false with no call.

- [ ] **Step 2: Run to verify they fail.** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./run-tests.sh --quick EvCalendarSettingsModelTests`. Expected: build failure (types missing).

- [ ] **Step 3: Split the protocol and implement the model.** Move the six methods into `EvCalendarSettingsAPI`, and make `EvCalendarAPI: EvCalendarSettingsAPI`. Existing conformers (`PWUsageAPI`, `TripsAPIStub`, `EvCalendarCoordinatorAPIStub`) need no changes. Error text comes from `EvCalendarSyncStatusPresentation.formatError(_:fallback:)` with the current fallbacks ("Could not load calendars.", "Could not add calendar.", "Could not update calendar.", "Could not remove calendar.", "Could not add ignored place.", "Could not remove ignored place."). A nil `api` leaves `phase == .loading` and makes every call a no-op.

- [ ] **Step 4: Run to verify they pass.** Same command. Expected: all pass.

- [ ] **Step 5: Commit.** `feat(ios): add EV calendar settings model`

---

### Task 2: On-phone link check

**Files:**
- Create: `cmd/ios-app/PWUsage/State/EvCalendar/CalendarLinkRules.swift`
- Create: `cmd/ios-app/PWUsage/State/EvCalendar/CalendarLinkChecker.swift`
- Test: `cmd/ios-app/PWUsageTests/CalendarLinkCheckTests.swift`

**Interfaces:**
- Produces:
  ```swift
  enum CalendarLinkProblem: Equatable { case invalid, notHTTPS, credentials, webPage, notCalendar, unreachable }
  enum CalendarLinkRules {
      static func normalize(_ input: String) -> Result<URL, CalendarLinkProblem>
      static func isCalendar(_ prefix: Data) -> Bool
      static func message(for problem: CalendarLinkProblem) -> String
      static let maxPrefixBytes = 4096
  }
  protocol CalendarFeedFetching: Sendable {
      func prefix(of url: URL, maxBytes: Int) async throws -> Data   // throws on transport error or non-2xx
  }
  struct URLSessionCalendarFeedFetcher: CalendarFeedFetching
  @MainActor @Observable final class CalendarLinkChecker {
      enum State: Equatable { case idle, checking, valid(URL), problem(CalendarLinkProblem) }
      private(set) var state: State
      init(fetcher: any CalendarFeedFetching = URLSessionCalendarFeedFetcher(),
           debounce: @escaping @Sendable () async throws -> Void = { try await Task.sleep(for: .milliseconds(500)) })
      func linkChanged(_ text: String)   // cancels any check in flight; empty text → .idle
      func retry()
      func waitForCheck() async          // test hook: awaits the in-flight task
  }
  ```

- [ ] **Step 1: Write the failing tests** (`@Suite("Calendar link check")`):
  - `normalizesLikeServer`: `"  <webcal://p1-caldav.icloud.com/published/2/abc> "` becomes `https://p1-caldav.icloud.com/published/2/abc`. `"webcals://x.com/a.ics"` becomes `https://x.com/a.ics`. A string wrapped in `"'…'"` gets its quotes stripped. These mirror `normalizeCalendarUrl` in `cmd/next-app/src/lib/ev-calendar/ics-fetch.ts:68`.
  - `rejectsLikeServer`: `"http://x.com/a.ics"` gives `.notHTTPS`, `"https://u:p@x.com/a.ics"` gives `.credentials`, and `"not a link"` and `"https://"` give `.invalid`.
  - `spotsWebPages`: each of these gives `.webPage`: `https://calendar.google.com/calendar/u/0/r`, `https://calendar.google.com/calendar/r/settings/calendar/abc`, `https://outlook.live.com/calendar/0/view/month`, `https://outlook.office.com/calendar/view/week`, `https://www.icloud.com/calendar/`, `https://app.fastmail.com/calendar/`. Each of these passes: `https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/private-123/basic.ics`, `https://outlook.office365.com/owa/calendar/abc/def/calendar.ics`, `https://user.fm/calendar/v1-abc/Personal.ics`.
  - `detectsCalendarPrefix`: `isCalendar` is true for `"BEGIN:VCALENDAR\r\n"`, for the same with a UTF-8 BOM or leading whitespace/newlines, and for lowercase `begin:vcalendar`. It's false for `"<!DOCTYPE html>"` and empty data.
  - `messagesMatchSpec`: `message(for: .webPage) == "That's the calendar's web page, not its iCal link."`, `.notCalendar == "This link didn't return a calendar."` and `.unreachable == "Couldn't reach this link."`. The other three are short and non-empty: `.invalid` "That doesn't look like a link.", `.notHTTPS` "Use the https or webcal link.", `.credentials` "Use a link without a username or password."
  - `checkerValid`: with a fake fetcher returning `BEGIN:VCALENDAR` and a no-op debounce, `linkChanged(url)` then `waitForCheck()` gives `.valid(normalizedURL)`, and the fetcher was asked for `maxBytes == 4096`.
  - `checkerNotCalendar` (an HTML prefix gives `.problem(.notCalendar)`). `checkerUnreachable` (the fetcher throws, giving `.problem(.unreachable)`, then `retry()` with the fetcher fixed gives `.valid`).
  - `checkerRuleProblemSkipsFetch`: `linkChanged("http://x/a.ics")` gives `.problem(.notHTTPS)` with 0 fetches.
  - `staleResultIgnored`: the fake fetcher holds its first call. `linkChanged(a)` then `linkChanged(b)`, then release both, gives `.valid(b)` and never `.valid(a)`. Record the state history to check.
  - `emptyResetsToIdle`.

- [ ] **Step 2: Run to verify they fail.** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./run-tests.sh --quick CalendarLinkCheckTests`. Expected: build failure.

- [ ] **Step 3: Implement.** `normalize`: trim, strip leading `<"'` and trailing `>"'`, trim again, replace a case-insensitive `^webcals?://` with `https://`, then parse with `URL(string:)`. Require a non-empty host, then check scheme `https` and empty user/password. Spot web pages by host and path: `calendar.google.com` without `/ical/`; `outlook.live.com` or `outlook.office.com`/`outlook.office365.com` whose path doesn't end in `.ics`; `www.icloud.com` + path prefix `/calendar`; `app.fastmail.com` + path prefix `/calendar`. `URLSessionCalendarFeedFetcher`: ephemeral configuration, `httpShouldSetCookies = false`, `timeoutIntervalForRequest = 15`. Use `bytes(for:)`, read until `maxBytes` or end of stream, then cancel. Throw on a non-2xx `HTTPURLResponse`. App Transport Security already blocks plain-http redirects. The checker keeps one `Task`, cancels it on each change, and ignores results from a cancelled or superseded task (compare a generation counter).

- [ ] **Step 4: Run to verify they pass.** Same command. Expected: all pass.

- [ ] **Step 5: Commit.** `feat(ios): check calendar links on the phone`

---

### Task 3: Shared charging notifications presentation

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Settings/ChargingNotificationsPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingView.swift` (`evNotificationButton` uses it; behavior unchanged)
- Test: `cmd/ios-app/PWUsageTests/ChargingNotificationsPresentationTests.swift`

**Interfaces:**
- Produces:
  ```swift
  enum ChargingNotificationsPresentation {
      enum State: Equatable { case offer, on, off }
      static func state(for status: UNAuthorizationStatus) -> State   // @unknown default → .offer
      static func symbol(for state: State) -> String                  // "bell" / "bell.fill" / "bell.slash"
      static func label(for state: State) -> String                   // "Notify me when to plug in" / "Charging notifications on" / "Charging notifications off"
      static let offerButtonTitle = "Notify Me When to Plug In"
      static let openSettingsTitle = "Open Settings"
      static func footer(locale: Locale) -> String
  }
  ```

- [ ] **Step 1: Write the failing tests:** `.notDetermined` gives `.offer`; `.authorized`, `.provisional` and `.ephemeral` give `.on`; `.denied` gives `.off`. Symbols and labels as above, exactly. `footer(locale: Locale(identifier: "en_US")) == "One alert per charge when a drive on your calendar is within 48 hours, timed to avoid 10 PM–7 AM."`

- [ ] **Step 2: Run to verify they fail.** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./run-tests.sh --quick ChargingNotificationsPresentationTests`

- [ ] **Step 3: Implement, and switch the toolbar bell to it.** Hours come from `EvChargeNotificationPlanner.deadlineHorizonSeconds / 3600`, and the times from `defaultQuietStartHour`/`defaultQuietEndHour` formatted with `Date.FormatStyle().hour(.defaultDigits(amPM: .abbreviated))` in the given locale on a fixed gregorian date. The dash is an en dash (U+2013). In `LoadTimingView.evNotificationButton`, replace the two local `switch`es with the presentation. Keep its tap behavior, emphasis color for `.on`, accessibility hint and identifier exactly as they are.

- [ ] **Step 4: Run to verify they pass,** plus `SmartShiftWarmupTests` to confirm nothing nearby broke.

- [ ] **Step 5: Commit.** `refactor(ios): share charging notification wording between Smart Shift and Settings`

---

### Task 4: Provider link steps

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Settings/CalendarProviderGuide.swift`
- Create: `cmd/ios-app/PWUsage/Views/Settings/CalendarProvidersView.swift` (list + detail page)
- Test: `cmd/ios-app/PWUsageTests/CalendarProviderGuideTests.swift`

**Interfaces:**
- Produces:
  ```swift
  struct CalendarProviderGuide: Identifiable, Equatable {
      let id: String; let name: String; let steps: [String]; let privacyNote: String; let helpURL: URL
      static let all: [CalendarProviderGuide]
  }
  struct CalendarProvidersView: View   // no inputs; pushed inside the Add sheet's NavigationStack
  ```

- [ ] **Step 1: Write the failing tests:** the `all` ids are exactly `["icloud", "google", "outlook", "fastmail"]` with names `iCloud`, `Google Calendar`, `Outlook`, `Fastmail`. Each has 3...4 non-empty steps, a non-empty `privacyNote` and an `https` `helpURL`.

- [ ] **Step 2: Run to verify they fail.** `PWUSAGE_TEST_TIMEOUT_SECONDS=240 ./run-tests.sh --quick CalendarProviderGuideTests`

- [ ] **Step 3: Research, then write the data.** For each provider, fetch its current official help page with the web-fetch tool. Write 3–4 short, sentence-case steps for getting the **public or secret iCal (.ics) link**, preferring the phone or web path. Write a one-line note on whether the link is private (Google's "secret address" is private, while iCloud's "Public Calendar" link can be viewed by anyone who has it). Starting points to verify, not trust:
  - iCloud: https://support.apple.com/guide/icloud/share-a-calendar-mm6b1a9479/icloud
  - Google: https://support.google.com/calendar/answer/37648
  - Outlook: https://support.microsoft.com/office/share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5
  - Fastmail: search fastmail.help for "share calendar ics link"

  The view is a `List` of names that pushes a detail page with numbered steps, the privacy note in a footer, and a `Link("Open \(name) Help", destination: helpURL)`. Navigation title: "Find Your Calendar Link".

- [ ] **Step 4: Run to verify they pass.**

- [ ] **Step 5: Commit.** `feat(ios): add calendar provider link steps`

---

### Task 5: Add sheet and edit screen

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Settings/EvCalendarAddSheet.swift`
- Create: `cmd/ios-app/PWUsage/Views/Settings/EvCalendarEditView.swift`

**Interfaces:**
- Consumes: `EvCalendarSettingsModel` (Task 1), `CalendarLinkChecker`/`CalendarLinkRules` (Task 2), `CalendarProvidersView` (Task 4), `EvCalendarSyncStatusPresentation`.
- Produces:
  ```swift
  struct EvCalendarAddSheet: View { init(model: EvCalendarSettingsModel) }   // dismisses itself on success
  struct EvCalendarEditView: View { init(model: EvCalendarSettingsModel, subscriptionID: String) }
  ```

- [ ] **Step 1: Build the Add sheet.** `NavigationStack` › `Form`, titled "Add Calendar". Fields in this order: label `TextField("Label (e.g. Personal, Family)")`; link `TextField("https:// or webcal:// calendar link")` with `.keyboardType(.URL)`, no autocapitalization or autocorrection, and a trailing status icon; the "Only events with a car #tag" toggle; and the Max Round Trip stepper (20...1000, step 10, default 400, showing "N mi", as today). The link field's `onChange` calls `checker.linkChanged`. Trailing icon by state:
  - `.checking`: small `ProgressView`
  - `.valid`: `checkmark.circle.fill` in green, accessibility label "Link works"
  - `.problem`: `exclamationmark.circle.fill` in orange, plus one footnote line `CalendarLinkRules.message(for:)` under the field. Show a "Retry" button only for `.unreachable`.
  - success shows no text.

  Below the fields, a `NavigationLink("Where Do I Find This Link?") { CalendarProvidersView() }`. The `.webPage` problem line also links there. The footer keeps today's copy. Toolbar: Cancel (`.cancellationAction`), and Add (`.confirmationAction`), which is enabled only when `checker.state` is `.valid` and not saving, and shows a `ProgressView` while saving. Add calls `model.add(url: rawLinkText, fields:)`: nil dismisses, and a message shows as a red footnote in the sheet.

- [ ] **Step 2: Build the edit screen.** It looks up the subscription by id in `model.subscriptions` (if it's missing, show nothing). Keep a local `@State var fields: EvCalendarFields`, seeded from the subscription. `Form` titled with the label (or `urlHost`):
  - **Details:** label `TextField` (`.onSubmit { await model.update(id, to: fields) }`), the #tag toggle (`.onChange` makes an immediate `update`), and the Max Round Trip stepper (no save on change).
  - **Status:** the status label and icon from `EvCalendarSyncStatusPresentation.summary(for:)`, the detail when present, and "Last checked …". Move the existing `formatTimestamp` here as a `static func` and reuse it from the list. Footer: "The calendar link can't be shown or changed. To use a different link, remove this calendar and add it again."
  - **Remove:** a destructive "Remove Calendar" button with the confirmation from Task 6 (title "Remove \(name)?", message "Smart Shift will stop planning around its drives.", buttons Remove/Cancel). On confirm: `await model.delete(id)`, then `dismiss()`.

  `.onDisappear`: run `Task { await model.update(id, to: fields); await model.endEditing() }`, skipping the update if the subscription was deleted. There is no Save button.

- [ ] **Step 3: Build and lint.** `./run-tests.sh --build-only` then `./lint.sh`. Expected: success, zero warnings, lint clean.

- [ ] **Step 4: Commit.** `feat(ios): add calendar add sheet and edit screen`

---

### Task 6: Main screen, Charging Notifications, ignored places, and docs

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Settings/EvCalendarSettingsView.swift` (rewrite the view; keep `EvCalendarSyncStatusPresentation`)
- Create: `cmd/ios-app/PWUsage/Views/Settings/EvCalendarEmptyStateCard.swift`
- Create: `cmd/ios-app/PWUsage/Views/Settings/ChargingNotificationsSection.swift`
- Check: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingView+Sheets.swift:47-56` (Done button alongside the new toolbar items)
- Modify: `TODO.md` only if an entry this work lands needs updating (the two follow-ups are already there)

**Interfaces:**
- Consumes: everything above; `coordinator.evNotificationStatus`, `coordinator.enableEvChargeNotifications()`, `coordinator.syncEvNotificationsIfNeeded()`, `coordinator.refreshEvCalendarForecast(forceSync:bypassCooldown:)`, `coordinator.applyEvCalendarForecast(_:)`, `coordinator.evCalendarAPI`.
- Produces: `EvCalendarSettingsView(coordinator:siteID:)` with the same initializer as today, so `SettingsView` and the Smart Shift sheet are unchanged.
  ```swift
  struct ChargingNotificationsSection: View { init(status: UNAuthorizationStatus, onEnable: @escaping () -> Void) }
  struct EvCalendarEmptyStateCard: View { init(onAdd: @escaping () -> Void) }
  ```

- [ ] **Step 1: Rewrite the main view.** It owns `@State var model` built in `init` from the coordinator:
  - `refreshForecast` calls `refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)`.
  - `syncForecast` calls `refreshEvCalendarForecast(forceSync: true)`.
  - `applyForecast` calls `applyEvCalendarForecast`.

  `List` layout:
  - Loading with no data: a "Loading calendars…" row.
  - `.failed(message)`: the message in red, not the card.
  - `showsEmptyState`: `EvCalendarEmptyStateCard`, opening the Add sheet. Use symbol `calendar.badge.plus`; title "Plan charging around your drives"; body "Link a calendar and Smart Shift finds upcoming trips, works out the miles, and makes sure the car is charged in time."; button "Add Calendar". You may refine the wording within the voice guide.
  - Otherwise, **Linked Calendars**: each row is a `NavigationLink` to `EvCalendarEditView`. It shows the name, "`host` · Max N mi", and a trailing status label. If the status has a `detail`, show it under the row in the status color.
    - `.swipeActions` with a destructive Delete sets a pending-delete item.
    - `.confirmationDialog` with title "Remove \(name)?", message "Smart Shift will stop planning around its drives.", Remove (destructive) and Cancel.
  - **Charging Notifications** (only when `!model.subscriptions.isEmpty`): `ChargingNotificationsSection(status: coordinator.evNotificationStatus, onEnable: { Task { await coordinator.enableEvChargeNotifications() } })`. It renders `ChargingNotificationsPresentation`: for `.offer`, a button with `offerButtonTitle` and the `bell` symbol; for `.on`, a row with `bell.fill` (in `Color.emphasis`) and the label; for `.off`, a row with `bell.slash` and the label, plus an "Open Settings" button opening `UIApplication.openNotificationSettingsURLString`. The footer is `ChargingNotificationsPresentation.footer(locale:)`.
  - **Ignored Places**: rows are plain text with `.swipeActions` Delete (no confirmation) calling `removeIgnoredPlace`. Last row: an "Add place or address to ignore" `TextField` plus an "Add" button. Keep the header and footer copy.
  - A screen-level `model.errorMessage`, shown as a red footnote row at the top when set.

  Toolbar `.primaryAction`: **+** (`Image(systemName: "plus")`, `.accessibilityLabel("Add Calendar")`) always; **Sync** (or a `ProgressView` while `isSyncing`) only when calendars exist. `.sheet` presents `EvCalendarAddSheet(model:)`. `.task(id: siteID) { await model.load(); await coordinator.syncEvNotificationsIfNeeded() }`, plus `.onChange(of: scenePhase)` running `syncEvNotificationsIfNeeded()` on `.active`. Remove the old add-form section and the inline toggle and Remove button.

- [ ] **Step 2: Check the Smart Shift sheet.** Open EV Calendars from Smart Shift: Done, +, and Sync must all show and work. Only if they collide, move Sync into the + menu or to `.topBarLeading`. Note the choice in the commit message.

- [ ] **Step 3: Build, lint, full tests.** `./run-tests.sh --build-only`, `./lint.sh`, then `PWUSAGE_TEST_TIMEOUT_SECONDS=900 ./run-tests.sh`. Expected: zero warnings, lint clean, all tests pass (fix any failure, even pre-existing).

- [ ] **Step 4: Check on the simulator.** Run the app (`run` skill) signed in to the beta/dev server. If the simulator has no signed-in session, stop and hand back to the owner with the worktree path and `open cmd/ios-app/PWUsage.xcodeproj`. Check in light and dark mode:
  - the empty card
  - adding a calendar: paste a Google web-page URL, then a working .ics URL, to see the green check, then Add
  - opening a calendar: change max round trip and go Back; confirm the row shows the new miles and one forecast refresh happened
  - swipe delete with confirmation
  - Charging Notifications in each state: deny in iOS Settings, come back, see the denied row; Open Settings; enable, come back, see it on
  - ignored place add and swipe delete

  Save screenshots in the session scratchpad and show them.

- [ ] **Step 5: Commit.** `feat(ios): rebuild EV Calendars settings as a list editor with charging notifications`
