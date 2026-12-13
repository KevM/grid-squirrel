# Full history is opt-in for engaged users

Status: design, 2026-12-12.

## Why

Every connected site walks its Tesla history back to the install date on its own
(`/api/cron/backfill-history`). That walk is the most expensive thing PWUsage does for a site: Tesla
calls, Supabase rows while a month is still inline, R2 storage and the archive passes that follow. Most
connected accounts never become regular users (71 of 89 accounts are revoked or must reconnect), so
much of that work goes to people who have left.

The owner wants people to **opt in** to loading their whole history, and only once they have shown
they use the app. Until then a site keeps its recent history (14 days) plus whatever the solar layout
scan loads.

## Goals

- The walk back to install starts for a site only after someone opts in.
- The offer appears only when the site has been used on **7 different days**, the first of them **at
  least 14 days ago**.
- The offer and the opt-in work in **both** the iOS app and the web app.
- The server enforces the gate. Neither app can start the walk by itself.

## Non-goals

- **The solar layout scan stays open to everyone.** It unlocks solar forecasting, which many features
  depend on. It walks back only until the layout is settled (`history-onboarding-service.ts`: 14 days
  when the layout is clear, 90 days when it needs a location, up to `MAX_DAYS_BACK` = 365), and the
  days it loads are stored. A site that never opts in therefore has 14 to 365 days.
- No guaranteed year of history before the opt-in. The owner chose this knowingly: Savings, Payback and
  Solar Health show less for a site that hasn't opted in.
- No change to the 14 days of recent history every site loads, the gap healing or the archive passes.
- No engagement analytics beyond what the gate needs.

## Anti-goals

- Counting background traffic as use. Widgets, Live Activities, TRMNL screens, MCP tools and crons read
  live data without anyone looking. If they counted, a widget installed once would earn the offer.
- Stopping walks that are already under way. Users who have them did nothing wrong.
- Nagging. No banners, cards or notifications before the site qualifies.
- Hiding the gate. A site that hasn't opted in has only 14 days or so, which shows in Savings, Payback
  and the history. Unexplained, that gap reads as a bug or as Tesla missing data.
- Game language ("unlock", "earn", streaks). It's the user's own data; the reason is cost, said plainly.

## Approaches

1. **The server checks the gate, and both apps show the offer (chosen).** The server records active
   days on the site, works out whether the site qualifies, and the backfill picks up only opted-in
   sites. Both apps read one state and post one opt-in. The rule lives in one place.
2. *Start the walk automatically once the gate is met.* Simpler, but it is not an opt-in, and users never
   learn the feature exists.
3. *Each app checks the gate.* The rule would be written twice, and the server would still need its own
   check before it walks.

## Design

### The scan starts by itself again

When detection moved from the phone to the server (2026-11-29/30), nothing kept starting the scan for
iOS users. The phone (`SolarSetupProgressModel`) only nudges a scan that is already `loading` or
`waiting`. The server creates the `SiteHistoryOnboarding` row only through the web dashboard and the
solar setup routes (`ensureActive`). Only 2 sites in Prod have ever been scanned.

Fix: the first counted active day (below), from either app, calls `HistoryOnboardingRepo.ensureActive`
when the site has no onboarding row. The `onboard-history` cron then runs the scan as it does for web
users. A site with a row (running, paused or finished) is left alone.

### Active days

Three nullable columns on `Site` (one new migration):

- `first_active_on date`: the site-local date of the first counted day.
- `last_active_on date`: the site-local date of the last counted day.
- `active_days integer NOT NULL DEFAULT 0`.

A day is counted the first time a person opens the site on that site-local date:

```sql
UPDATE "Site"
SET active_days = active_days + 1,
    last_active_on = $2,
    first_active_on = COALESCE(first_active_on, $2)
WHERE id = $1 AND last_active_on IS DISTINCT FROM $2
```

`$2` is today in the site's time zone. That is at most one write per site per day, and repeat opens are
no-ops. A site with no time zone is not counted (the backfill needs one anyway).

**What counts as opening the site:**

- **Web:** a signed-in render of the site dashboard (`src/app/site/[id]/page.tsx`), after the existing
  session and membership checks. Other web pages don't count. Bearer-auth TRMNL routes never reach it.
- **iOS:** the app calls a new `POST /api/site/[id]/activity` when it becomes active with a site selected,
  and when the user switches sites. The hook is the app model's `scenePhaseChanged(isActive:)` path. The
  widget extension, Live Activity updates and background refresh never call it. The phone may skip the
  call when it already got a success for that site on that local date.
- **Not counted:** `/api/site/[id]/power` (the widget reads it too), Live Activities, TRMNL, MCP tools and
  crons.

Use by any member of a shared site counts toward that site.

### The iOS "Older History" row becomes "Full History", the opt-in

iOS already has a way into deep history. The Solar System screen's "Older History" row (renamed
"Full History" everywhere it appears, including `SiteDeepHistoryPresentation.title`) and the tab
accessory (`SiteDeepHistoryModel`, `SiteDeepHistory`, `SiteDeepHistoryPresentation`) let the user tap
Load. The phone then walks back in slices while the app is in the foreground, calling
`POST /api/site/[id]/days` for each slice. Nothing gates it today.

The owner chose to make that row the opt-in:

- The row's state comes from the server's history access state. Load appears only when the state is
  `available`, and tapping it posts the opt-in. While `loading` the row and the accessory show the
  server's progress; at `covered` they say all history is loaded.
- The phone-driven walk is removed: `SiteDeepHistory`, its saved progress and store, and its Stop,
  pause and resume handling. The server's background walk does the work. It takes hours instead of the
  minutes a foreground walk took; the owner accepted that.
- `POST /api/site/[id]/days` refuses a fill that reaches more than 365 days back for a site that has not
  opted in (and is not grandfathered). It answers with a clear error the apps never hit in normal use.
  Recent fills (web `DataSyncer`, the phone's sync) are unchanged. The builder checks which callers
  fill older ranges and confirms none of them breaks.

### History access state

One server function works out the state for a site; both apps read it:

| State | Meaning |
| --- | --- |
| `covered` | Nothing older to load: the stored history already reaches the history start (`siteHistoryStart(installed, history_backfill_from)`), or the walk has finished. |
| `locked` | Not yet available. Includes `activeDays` and `daysNeeded` (7), `availableOn` when the 14-day rule is what's missing, and `blockedBy` (`rate_plan`, `tesla` or `no_data`) when the site qualifies but the walk couldn't start. |
| `available` | Qualified, not opted in, and the walk could run: show the offer. |
| `loading` | Opted in (or grandfathered) and the walk is not finished. Includes the oldest loaded day, so the apps can say how far back it has reached. |

The first check is `covered`, so a site whose stored history already reaches its start never sees an
offer. A site qualifies when `active_days >= 7 AND first_active_on <= today - 14 days`.

The offer is shown only when the walk could actually start: the same prerequisites `findSites` checks
(a time zone, a usable Tesla connection, a rate plan, at least one stored day). A qualified site missing
one stays `locked` with `blockedBy` set, so nobody opts in and then watches "Loading history" go nowhere. A missing Tesla
connection is already handled by the reconnect prompts. Put those prerequisites in one SQL fragment
shared by `findSites` and the state function, with the cron gate covered by the parity test.

`POST /api/site/[id]/activity` counts the day and returns this state, so iOS needs one call. The web
page computes it server-side during the same render.

### Opting in

- New column `Site.history_opted_in_at timestamptz`.
- `POST /api/site/[id]/history/opt-in`: requires a session that may view the site. It sets the column only
  when the state is `available` and returns the new state. In any other state it changes nothing and
  returns the current state, which makes a retry harmless. Both apps use it.
- Any member who can view the site may opt in. The walk uses the site's connection account, as it does
  today.

### The backfill picks up only opted-in sites

Add the condition to both copies of the selection, keeping them in step:

- `findSites` in `src/lib/history-archive/backfill-history.ts`.
- The `backfill-history-trigger` pg_cron gate (last scheduled in `20261212075316_cron_gate_backfill_and_check_users.sql`).
  It is re-scheduled in the new migration with the same schedule and target.

```sql
AND (s.history_opted_in_at IS NOT NULL OR b.site_id IS NOT NULL)
```

**Grandfathering:** a site that already has a `SiteHistoryBackfill` row has started its walk, and that walk
continues (52 sites in Prod, 14 finished). `restart`-style admin tools that delete the row would put the
site behind the opt-in; that is acceptable.

The migration must not mention the dev marker (a test enforces it). No dev-specific behaviour is needed.

### What people see

Copy follows `docs/voice-and-terms.md`: plain, benefit first, no exclamation marks.

- **`available`:** a card. Title "Load your full history". Body along the lines of "Bring in your energy
  history back to {install month year}, so Savings and Payback cover every year. It loads in the
  background and can take up to a day." One button: "Load history".
- **`loading`:** the card becomes a quiet status line: "Loading history, about {40}% done. This can take
  up to a day." ("Loading history. This can take up to a day." before the walk has a position.) It
  disappears at `covered`.
- **`locked`:** no card, no banner. The gate is explained only where the missing history shows (below).
- **`covered`:** nothing.

**Being open about the gate.** The owner chose to say plainly why the full history isn't there yet, at the
point of need only. Each place where a site's history runs out shows one quiet line with the progress:

- "Your full history loads once you've used PWUsage on 7 days. 3 so far."
- When the days are met and only the 14-day rule is left: "Your full history is available from {availableOn}."
- When `blockedBy` is set, the line names the fix instead: "Add your rate plan to load your full history"
  (`rate_plan`, linking to the rate plan setup). For `tesla` the existing reconnect prompt already shows,
  so the line just says your full history loads after reconnecting. For `no_data` show nothing.
- Where the reason fits (the iOS row's detail, the web settings entry), one sentence says why: PWUsage is
  free, and loading years of Tesla data has a real cost, so it loads once you're settled in.

Where the line appears:

- iOS: the "Full History" row on the Solar System screen (its status line).
- Web: where the history view's day list or year picker reaches the oldest stored day, and in the
  Savings and Payback panels when their coverage starts after the install date.
- Web site settings: the same line in the entry that holds the offer.

When the state turns `available`, those lines become the Load action.

Placement of the offer:

- **Web:** on the site dashboard, below the solar setup banner (`SolarOnboardingBanner`) and in the same
  style.
- **iOS:** the existing "Full History" row on the Solar System screen and the tab accessory (above).
  When the state turns `available`, the accessory shows the offer once so people find it.

The web card and the iOS accessory's offer can be dismissed on that device. The offer stays reachable,
so dismissing it never loses it: in the web site settings page, and in the iOS "Full History" row.

### Loading progress (added 2026-12-12)

The walk loads at most 15 Tesla days per site every 10 minutes, so three years take about 12 hours.
To keep that honest:

- The access state carries `progress` (0 to 0.99, from `SiteHistoryBackfill.started_from`,
  `checked_from` and the history start) while `loading`, and `completedAt` (the walk's `finished_at`)
  at `covered`.
- A read-only `GET /api/site/[id]/history/access` returns the state without counting a day. While a
  loading indicator is on screen, both apps re-read it every 90 seconds.
- When a walk finishes, each app shows "All your history is loaded, back to {Mar 2023}." once per device,
  within 30 days of `completedAt`. iOS marks it seen only once it is on screen.

### Observability

- `site.history.opted-in` (`info`, with `siteId` and `activeDays`) when the opt-in sets the column.
- The activity route logs nothing on success; the request log already records it.
- Add both routes to `docs/operations/observability.md` where routes and events are listed.

### Egress

- Activity: one indexed single-row `UPDATE` per site per day, and a small state read. The phone's
  once-a-day skip removes repeat calls.
- The cron gate gains one column check on rows it already reads.

## Decided by the owner

- The opt-in is in both apps.
- The gate is 7 days of use, the first at least 14 days ago.
- The solar layout scan is not gated.
- The server checks the gate, and both apps show the offer (approach 1).
- Only a person opening the app counts as use: the web dashboard render and the iOS app coming to the
  foreground. Widgets, Live Activities, TRMNL and MCP don't count.
- No guaranteed year before the opt-in: 14 days plus whatever the scan loads.
- The iOS row is renamed "Full History"; its Load becomes the opt-in, and the phone-driven walk is removed.
- Be open about the gate, but only where the missing history shows: one quiet line with progress, no
  banners or notifications before the site qualifies, and no game language.

## Calls I made (the owner can change them)

- Walks already started keep running (grandfathered).
- Any member of a shared site counts toward it and may opt in.
- The web card and the iOS accessory offer are dismissible per device; web site settings and the iOS
  "Full History" row always keep the offer.
- iOS counts a day through an explicit `POST /activity` rather than a header on `/power`, so the read
  route keeps no side effect.
- The first active day starts the solar layout scan when the site has never had one.
- The offer waits for the walk's prerequisites (rate plan, connection, a stored day).
- `POST /days` refuses fills more than 365 days back until the opt-in.

## Left to the builder

- Route names and response field names, apart from the state names above.
- The SwiftUI and React component structure, and where the per-device dismissal is stored.
- Whether the web site settings page and iOS site settings show the full card or a simpler row.
- Test layout. The Postgres integration tests (`scripts/test-compact-history.sh`) must cover the counting
  `UPDATE`, the state function and parity between `findSites` and the cron gate.
