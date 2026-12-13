# Grid Squirrel Rename (Step 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Grid Squirrel name, artwork and transition copy across the web app, the iOS app,
the widgets, TRMNL and the App Store listing. The domain and Tesla sign-in stay as they are.

**Architecture:**
- Each app gets one brand module that holds the name, tagline and transition copy (temporary, until
  step 2), and every user-visible string reads from it.
- A guard stops the old name from coming back: a Vitest scan of string literals on the web, and a
  SwiftLint custom rule on iOS.
- Artwork comes from the brand kit in `docs/grid-squirrel/` (PR #618; this branch is stacked on it).

**Tech Stack:** Next.js App Router, TypeScript, Vitest, Tailwind (`cmd/next-app`). SwiftUI, XcodeGen
`project.yml`, SwiftLint and Icon Composer `.icon` (`cmd/ios-app`). `asc` CLI. Cloudflare API.

**Spec:** `docs/superpowers/specs/2026-12-13-grid-squirrel-rename-design.md`

## Global Constraints

- **Display name:** "Grid Squirrel", two words. `GridSquirrel` only for domains and handles.
- **Taglines:**
  - "Use power when it costs less." is the headline and App Store subtitle. The subtitle drops the
    period.
  - "Store sunshine. Spend wisely." is only for solar campaigns and is not used in-app.
- **Words:**
  - Tesla and Powerwall wording stays where it is accurate.
  - The `docs/voice-and-terms.md` word list (Smart Shift, Battery Saver, job, rate plan, export
    cushion, Sync to Tesla) is unchanged.
- **Kept on purpose. Never rename:**
  - the domain `pwusage.fm.rodeo`
  - bundle IDs `fm.rodeo.pwusage…` and the BGTask identifier
  - the URL scheme `pwusage://`, and the logger subsystem
  - `X-PWUsage-App-Version` and `X-PWUsage-History-Refresh`
  - `urn:pwusage:integrations:v1` and `pwusage-rate-plan-handoff/v1` (including
    `pwusage-rate-plan-check.md`)
  - `PWUSAGE_*` env vars and `PWUSAGE_TOKEN` in examples
  - `pwusage-core*` and `PWUsageCore*`
  - localStorage and event keys (`pwusage:*`, `pwusage_last_site_tab`)
  - the R2 bucket names, the Axiom dataset, the MCP server `name: 'pwusage'`, the
    `PWUsage-Calendar/1.0` user agent, Xcode targets and schemes, and the `PWUsageLogo` asset
    name. Its image changes; the name does not.
- **Transition copy** comes from one shared constant per app (web `TRANSITION_COPY`, iOS
  `Brand.Transition`), so step 2 can delete it in one change. Exact text:
  - Sign-in note: `Tesla will ask you to allow “pwusage”. That’s us, Grid Squirrel’s earlier name.`
  - Footer: `Grid Squirrel was called PWUsage. Same app, same account, and the same address for now.`
  - Support question: `Why does the address say pwusage?`
  - Support answer: `Grid Squirrel used to be called PWUsage. We’re keeping pwusage.fm.rodeo for now so your sign-in, TRMNL display and connected apps keep working. When we move to gridsquirrel.app, the old links will still work.`
  - Redirect banner: `You’re in the right place. Grid Squirrel lives at pwusage.fm.rodeo while we finish the move.`
- **Copy style:** curly apostrophes (’) in new copy, matching the existing strings.
- **Verification before each commit:**
  - Web: `npm run typecheck && npm run lint && npx vitest --run` in `cmd/next-app`.
  - iOS: `./cmd/ios-app/lint.sh` clean, zero compiler warnings, and
    `PWUSAGE_TEST_TIMEOUT_SECONDS=900 ./cmd/ios-app/run-tests.sh --quick`.
- **Commits:** `-c commit.gpgsign=false`, conventional messages, ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **PRs:**
  - The web PR covers Tasks 1–6 on `feat/grid-squirrel-rename`, a draft based on
    `docs/grid-squirrel-brand`.
  - The iOS PR covers Tasks 7–11 on `feat/grid-squirrel-rename-ios`, branched from the web branch.

## Review Focus

1. **Longer name in tight layouts.** "Grid Squirrel" is 13 characters against "pwusage"'s 7.
   Watch the mobile web header, the Live Activity `.small` family (69.5pt), widget captions and the
   iOS Home Screen label. Nothing should cut off mid-word. Covered in Tasks 2, 9 and 10.
2. **`?via=gridsquirrel` reaching non-marketing routes.** `/login`, `/oauth/*`, `/auth/*`, `/api/*`
   and `/continue` must ignore it and behave exactly as without it. Covered in Task 5's test.
3. **Banner dismissal without storage.** In Safari private mode, localStorage throws. The banner
   must still close for the current page and must never crash the page. Covered in Task 5's test.
4. **Possessives and sentence starts.** Replace "PWUsage’s plan" with "Grid Squirrel’s plan", and
   lowercase "pwusage reads…" with "Grid Squirrel reads…". Never produce "grid squirrel" or "Grid
   Squirrel's" with a straight apostrophe. Covered in Tasks 4 and 9.
5. **Dark mode artwork.** Voltage replaces Horizon in dark mode on the web hero and the iOS
   sign-in screen. Never show the light sky behind dark-mode text. Covered in Tasks 3 and 10.

---

## Web (PR 1)

### Task 1: Brand module and legacy-name scanner

**Files:**
- Create: `cmd/next-app/src/lib/brand.ts`
- Create: `cmd/next-app/src/lib/legacy-brand-scan.ts`
- Test: `cmd/next-app/src/lib/legacy-brand-scan.test.ts`

**Interfaces:**
- Produces:
  - `BRAND_NAME = 'Grid Squirrel'`
  - `BRAND_TAGLINE = 'Use power when it costs less.'`
  - `FORMER_NAME = 'PWUsage'`
  - `TRANSITION_COPY: { signInNote; footer; supportQuestion; supportAnswer; redirectBanner }`
    (strings from Global Constraints)
  - `VIA_PARAM = 'via'`, `VIA_VALUE = 'gridsquirrel'`
  - `findLegacyBrandStrings(source: string, fileName: string): { line: number; text: string }[]`

- [ ] **Step 1: Write failing tests** for `findLegacyBrandStrings`. Use the TypeScript compiler
  API to walk string literals, no-substitution templates, template heads, middles and tails, and
  JSX text, so comments are never scanned. Flag a match of
  `/(?<![\w.:\/-])(pwusage|powerwall usage)(?![\w\/:-]|\.\w)/i` inside the literal text.

  | Input | Flagged? |
  | --- | --- |
  | `const a = 'Open pwusage to refresh';` | yes (1) |
  | `<p>About Powerwall Usage</p>` | yes |
  | `'PWUsage’s plan'` | yes |
  | `'pwusage.'` | yes (the name, then the end of the sentence) |
  | `'https://pwusage.fm.rodeo/x'`, `'pwusage://auth/callback'`, `'urn:pwusage:integrations:v1'`, `'pwusage-rate-plan-handoff/v1'`, `'X-PWUsage-App-Version'`, `'PWUSAGE_TOKEN'`, `'pwusage:history-changed'`, `'pwusage_last_site_tab'` | no |
  | `// pwusage comment` and `/** PWUsage */` | no |
  | `'Grid Squirrel'` | no |

- [ ] **Step 2:** Run `npx vitest --run src/lib/legacy-brand-scan.test.ts`. Expect FAIL (module
  missing).
- [ ] **Step 3:** Implement both files.
- [ ] **Step 4:** Run the same command. Expect PASS.
- [ ] **Step 5:** Commit: `feat(web): add Grid Squirrel brand module and legacy-name scanner`.

### Task 2: Name, titles, icons and link previews

**Files:**
- Modify: `src/lib/social-metadata.ts`
  - `SITE_NAME = BRAND_NAME`
  - `APP_TITLE`: `Grid Squirrel`, or `Grid Squirrel (Preview)` on preview deploys
  - `DEFAULT_DESCRIPTION` stays
- Modify: `src/components/GlobalHeader.tsx` (wordmark, `aria-label="Grid Squirrel home"`, the
  logo image is the kit mark), `src/components/Footer.tsx`, and every page or layout `title` that
  says "Powerwall Usage". Find them with `rg -n "Powerwall Usage" src/app`. They must build titles
  from `BRAND_NAME`, for example `TRMNL Display | Grid Squirrel`.
- Replace with renders from `docs/grid-squirrel/assets/default.png` (light) or
  `horizon-mark.svg`, keeping each file's pixel size: `src/app/icon.png` (1024),
  `src/app/apple-icon.png`, `public/favicon.ico` (16/32/48), `public/apple-touch-icon*.png`,
  `public/mcp-icon.png` and `public/trmnl-icon*.png`. For TRMNL, use the one-color `ink.svg`.
- Modify: `src/lib/og-hero-images.tsx`. `homeHeroImage()` renders
  `public/brand/horizon-hero.png` (copied from the kit and downscaled to 2400×1260) at 1200×630.
  The iOS and TRMNL heroes are unchanged.
- Test: `src/lib/social-metadata.test.ts` (create it if missing). Also update the header and
  footer tests if they exist.

- [ ] **Step 1: Write failing tests:**
  - `SITE_NAME === 'Grid Squirrel'`
  - `APP_TITLE === 'Grid Squirrel'`, with `VERCEL_ENV` stubbed to `production`
  - `APP_TITLE === 'Grid Squirrel (Preview)'`, with `VERCEL_ENV` stubbed to `preview`
  - The GlobalHeader render contains `Grid Squirrel` and not `Powerwall Usage`
- [ ] **Step 2:** Run them. Expect FAIL.
- [ ] **Step 3:** Implement the changes and replace the icon files. Use `sips` or `rsvg-convert`
  for the PNGs. Make `favicon.ico` with `magick` if installed; otherwise use `sips` PNGs plus
  `png2ico`.
- [ ] **Step 4:** Run the full web verification. Then load the deployed page or `npm run dev` at
  375px width and confirm the header wordmark doesn't wrap or cut off (Review Focus 1).
- [ ] **Step 5:** Commit: `feat(web): rename to Grid Squirrel in titles, header, icons and link previews`.

### Task 3: Landing and about page identity

**Files:**
- Modify: `src/app/page.tsx` (signed-out home) and `src/app/about/page.tsx`
- Create: `public/brand/horizon-hero.svg` and `public/brand/voltage-skyline.svg` (from the kit)
- Reference: `docs/grid-squirrel/index.html`, "Website" section. Port the markup and copy; don't
  link the proposal.

The hero:
- Shows the "Grid Squirrel" wordmark, the `BRAND_TAGLINE` headline and the existing sub-line.
- Shows Horizon artwork in light mode and Voltage in dark mode. Use a `<picture>` with
  `prefers-color-scheme`, or Tailwind `dark:` classes on two images. Use theme vars, never
  hardcoded `bg-white` (see `project_tailwind_theming_vars`).
- Keeps the existing "Log in with Tesla" action and the TestFlight line. The TestFlight line now
  reads `New: the Grid Squirrel iPhone app is in beta. Join on TestFlight →`.

Add the "Now or later?" Smart Shift sample (EV charging and Dishwasher toggles, with the kit's
example figures) and the battery section. Dashboard pages are untouched.

- Test: `src/app/about/page.test.tsx` (it exists) and `src/app/page.test.tsx` (create it if
  missing). Check that:
  - the render contains `Use power when it costs less.`;
  - the Smart Shift sample shows `Plug in at 10 PM` / `Save about $4.80` by default;
  - after selecting Dishwasher it shows `Start at 10 PM` / `Save about $0.30`.

- [ ] **Step 1:** Write the failing tests.
- [ ] **Step 2:** Run them. Expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the full web verification. Take screenshots in light and dark mode at 375px
  and 1280px, and check that dark mode shows Voltage (Review Focus 5).
- [ ] **Step 5:** Commit: `feat(web): Grid Squirrel landing and about hero`.

### Task 4: Copy sweep and repo-wide guard

**Files:**
- Create: `cmd/next-app/src/lib/legacy-brand-guard.test.ts`. It walks every non-test
  `.ts`/`.tsx` file under `src/`, runs `findLegacyBrandStrings`, and expects no hits outside
  `ALLOWED`.
- `ALLOWED` is a `Set` of `relativePath:trimmedLiteral` entries. Each one needs a comment saying
  why. Expected entries:
  - the MCP server `name: 'pwusage'`
  - the Axiom/application-name literals
  - the `https://your-pwusage-host` example
  - `TRANSITION_COPY` in `brand.ts`, which names the old brand on purpose
- Modify: every hit the guard reports. There are about 130 across about 60 files. Examples:
  - `rate-plan-presentation.ts`, `tesla-tariff-sync-service.ts` (`UNCONFIRMED_COPY`) and
    `full-history/full-history-copy.ts`
  - `proxy.ts` (`Update Grid Squirrel to continue.`) and `tariff-ai-handoff.ts` prompt prose.
    The schema id stays.
  - `lib/mcp/server.ts` (`title: BRAND_NAME`; `name` stays) and `lib/mcp/output-schemas.ts`
  - `SignInRequired.tsx`, `TeslaSyncDialog.tsx`, the TRMNL pages ("Add the Grid Squirrel plugin in
    TRMNL…"), `mcp/page.tsx`, `no-sites`, `account-delete`, `privacy`, `terms`, `support`,
    `feed.xml`, `styleguide` and `oauth/authorize`
- Modify: the matching `*.test.ts(x)` expectations. They assert copy, so update the expected
  strings to the new copy and never weaken the assertions.

- [ ] **Step 1:** Write `legacy-brand-guard.test.ts`. Run it and expect FAIL listing about 130
  hits.
- [ ] **Step 2:** Replace each hit with `BRAND_NAME` (interpolated) or the literal "Grid
  Squirrel". Use `Grid Squirrel’s` for possessives (Review Focus 4). Where the old copy says
  "pwusage" mid-sentence, rewrite so the sentence reads naturally.
- [ ] **Step 3:** Update the copy tests that assert old strings.
- [ ] **Step 4:** Run the full web verification. Expect PASS, including the guard.
- [ ] **Step 5:** Commit: `feat(web): use the Grid Squirrel name in all user-facing copy`.

### Task 5: Transition copy and redirect banner

**Files:**
- Create: `src/components/brand/TeslaConsentNote.tsx`. It renders `TRANSITION_COPY.signInNote` in
  small secondary text. Place it under every "Log in with Tesla" / "Sign in with Tesla" action;
  find them with `rg -n "with Tesla" src --glob '!*.test.*'`.
- Create: `src/components/brand/RedirectBanner.tsx` (client component).
  - When the URL has `via=gridsquirrel` and the dismissal key `gridsquirrel:redirect-banner-dismissed`
    isn't set, it shows `TRANSITION_COPY.redirectBanner` with a Close button.
  - On mount it removes `via` from the address with `history.replaceState`, keeping the other
    params and the hash.
  - On close it sets the key. Wrap the storage read and write in `try/catch`, so that without
    storage it hides for this page only.
- Mount the banner only in the marketing pages: `/`, `/about`, `/ios`, `/support` and `/trmnl`.
- Modify: `src/components/Footer.tsx` to add `TRANSITION_COPY.footer`.
- Modify: `src/app/support/page.tsx` to add the question and answer.
- Test: `src/components/brand/RedirectBanner.test.tsx`, `src/components/brand/TeslaConsentNote.test.tsx`
  and `src/proxy.test.ts`. Tests:
  - `shows the banner when via=gridsquirrel is present`
  - `strips via but keeps other params and the hash`. Start from
    `/?via=gridsquirrel&utm=x#faq`; expect `/?utm=x#faq`.
  - `stays hidden once dismissed`
  - `still closes when localStorage throws` (stub `getItem` and `setItem` to throw; Review
    Focus 3)
  - `ignores other via values`
  - In `proxy.test.ts`: `/login?via=gridsquirrel` and `/oauth/authorize?...&via=gridsquirrel` get
    the same response as without `via` (Review Focus 2)
  - The consent note text equals `TRANSITION_COPY.signInNote`

- [ ] **Step 1:** Write the failing tests.
- [ ] **Step 2:** Run them. Expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the full web verification. Expect PASS.
- [ ] **Step 5:** Commit: `feat(web): transition copy for the pwusage address and Tesla consent screen`.

### Task 6: Voice guide and docs

**Files:**
- Modify: `docs/voice-and-terms.md`
  - Change "How pwusage sounds…" to "How Grid Squirrel sounds…".
  - Replace the **Calm** principle with **Playful, not silly**: "A little warmth and wit in brand
    moments (welcome, empty states, the landing page). Alerts, battery controls and money figures
    stay plain."
  - Add a "Name" entry: "Grid Squirrel, two words. GridSquirrel only in domains and handles. The
    code name PWUsage stays in identifiers."
- Modify: `AGENTS.md` (root) and `cmd/next-app/README.md` / `cmd/ios-app/README.md` intros with
  one line: "Grid Squirrel (code name PWUsage)". Don't rewrite the rest.
- Modify: `TODO.md`. Add a step 2 entry: own accounts, the move to gridsquirrel.app, removing
  `TRANSITION_COPY` and `Brand.Transition`, and reversing the Cloudflare redirect.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** Run `npx prettier --check` on the changed Markdown files, if the repo formats
  Markdown.
- [ ] **Step 3:** Commit: `docs: Grid Squirrel voice guide and code-name note`.
- [ ] **Step 4:** Push and open the draft web PR against `docs/grid-squirrel-brand`. Include
  light and dark screenshots of the landing page in the PR.

## iOS (PR 2)

### Task 7: Brand constants and SwiftLint guard

**Files:**
- Create: `cmd/ios-app/Shared/Brand.swift`. It compiles into the app and the widgets.
  - `enum Brand { static let name = "Grid Squirrel"; static let tagline = "Use power when it costs less." }`
  - `enum Brand.Transition { static let signInNote = …; static let footer = … }` (the Global
    Constraints text)
- Modify: `.swiftlint.yml`. Add a custom rule `legacy_brand_name` with `match_kinds: [string]`,
  severity error and the message "Use Brand.name — the app is Grid Squirrel". Its regex
  matches the bare word `pwusage`, `PWUsage`, `Pwusage` or `Powerwall Usage`, but not when the
  word is followed by `[-_:/]`, `.` plus a letter, or a capital letter (identifiers), and not the
  literal `"pwusage"` used for the URL scheme or folder names. Exclude `Brand.swift` and test
  targets with `excluded`.
- Test: from the repo root, `./cmd/ios-app/lint.sh`.

- [ ] **Step 1:** Add the rule. Run lint and expect FAIL, listing about 35 hits (the Swift string
  list from the spec survey).
- [ ] **Step 2:** Prove both directions with a scratch file containing `"Open pwusage"` (must
  hit) and `"pwusage"` / `"X-PWUsage-App-Version"` / `"pwusage://dashboard"` (must not hit).
  Delete the scratch file afterwards.
- [ ] **Step 3:** Add `Brand.swift`, then commit the rule and constants together with Task 9 so
  that every commit stays lint-clean. Don't commit separately.

### Task 8: Display name and app icon

**Files:**
- Modify: `cmd/ios-app/PWUsage/Info.plist`: `CFBundleDisplayName` = `Grid Squirrel`.
- Replace: `cmd/ios-app/PWUsage/AppIcon.icon` with the contents of `docs/grid-squirrel/Grid
  Squirrel.icon`. Keep the folder name `AppIcon.icon` so `project.yml`'s
  `ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon` resolves.
- Delete `Assets.xcassets/AppIcon.appiconset` only if the deployment target is iOS 26 or later
  (check `project.yml`); otherwise regenerate it from `default.png`.
- Replace: the `PWUsageLogo.imageset` images with renders of `horizon-mark.svg` and
  `voltage-mark.svg` (light and dark appearances), keeping the asset name.
- Run `./cmd/ios-app/generate.sh`.

- [ ] **Step 1:** Make the changes. Build the `PWUsage` scheme with zero warnings.
- [ ] **Step 2:** Install on a device with the `phone` skill. Check the Home Screen label "Grid
  Squirrel" (Review Focus 1). If it shows "Grid Squi…", change `CFBundleDisplayName` to
  `GridSquirrel` and note it in the PR.
- [ ] **Step 3:** Check the light, dark, tinted and clear icon appearances in the Home Screen
  customize sheet.
- [ ] **Step 4:** Commit: `feat(ios): Grid Squirrel display name and icon`.

### Task 9: Swift copy sweep

**Files:** every hit from Task 7's rule. Examples:
- `Shared/TodayEnergyPresentation.swift:147` and `TodayEnergySingleMetricContent.swift`
  (widgets)
- `Shared/BatteryHold/BatteryHoldActivityPresentation.swift`, the Live Activity
  ("Stopped in Grid Squirrel")
- `BatteryHoldPresentation.swift` and `BatteryHoldActiveSection.swift`
- `AppUpdateRequiredView.swift`, `TeslaDivergenceCopy.swift`, `TeslaSyncCopy.swift`,
  `RatePlanReviewPresentation.swift`, `RateEstimatesPresentation.swift` and `FullHistoryPresentation.swift`
- `SettingsView.swift` ("Sign out of Grid Squirrel?") and `AboutSheet.swift`
- `ConnectionsSettingsView.swift`, `TrmnlPresentation.swift`, `HomeLocationSheet.swift`,
  `SignInView.swift` (the accessibility hint) and `TeslaSyncSheet.swift`
- `RatePlanAiHandoffSheet.swift`

Strings that the server and the app share must match the web wording from Task 4, character for
character. Examples are `TeslaSyncCopy.unconfirmed` and the full-history reason.

- Test: update the `PWUsageTests` expectations that assert these strings.

- [ ] **Step 1:** Replace each hit with `Brand.name` interpolation, using `Brand.name + "’s"` for
  possessives.
- [ ] **Step 2:** Update the test expectations.
- [ ] **Step 3:** Run lint (expect clean) and `run-tests.sh --quick` (expect PASS).
- [ ] **Step 4:** Check the Live Activity `.small` family and the widget's "Open Grid Squirrel"
  caption in the simulator preview. Nothing should cut off mid-word (Review Focus 1). If it does,
  shorten the copy, e.g. "Open app"; don't shrink the font.
- [ ] **Step 5:** Commit (including Task 7's rule and `Brand.swift`):
  `feat(ios): Grid Squirrel name in app, widget and Live Activity copy, with lint guard`.

### Task 10: Sign-in screen identity

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Auth/SignInView.swift`
- Create: `Assets.xcassets/BrandHorizon.imageset` (from `horizon-mobile.svg`, PDF/SVG with
  preserved vector data) and `BrandVoltage.imageset` (from the Voltage artwork). Alternatively,
  use one imageset with light and dark appearances.
- Reference: the iPhone section of `docs/grid-squirrel/index.html`

Layout:
- Full-bleed artwork, Horizon in light mode and Voltage in dark mode.
- The "Grid Squirrel" wordmark in the system font.
- `Brand.tagline` as the subtitle.
- The existing "Sign in with Tesla" button, "Try the demo" and the Privacy link.
- `Brand.Transition.signInNote` under the button, in `.footnote`, `.secondary`.

- Test: add a `SignInPresentation` unit test, or extend the existing one if there is one. It
  asserts that the subtitle equals `Brand.tagline` and that the note equals
  `Brand.Transition.signInNote`.

- [ ] **Step 1:** Write the failing test. Run it and expect FAIL.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run lint and the tests. Take simulator screenshots in light and dark mode on the
  smallest supported iPhone and on a Pro Max (Review Focus 5). Check Dynamic Type at XXL: the note
  wraps and doesn't get cut off.
- [ ] **Step 4:** Commit: `feat(ios): Grid Squirrel sign-in screen`.

### Task 11: App Store screenshots and metadata

Read `ASC.md` first, and use the default App-Manager profile.

- [ ] **Step 1:** Regenerate the screenshots with the `PWUsageScreenshots` target and fastlane
  `screenshots`. The captions are:
  - "Know when to plug in."
  - "See what powers your home."
  - "Follow your bill as it grows."

  Commit them: `chore(ios): Grid Squirrel App Store screenshots`.
- [ ] **Step 2:** Push and open the draft iOS PR. Include device photos of the Home Screen and
  sign-in.
- [ ] **Step 3 (release time, after the iOS PR merges):** with `asc`, set:
  - app name `Grid Squirrel`
  - subtitle `Use power when it costs less`
  - description and keywords from the kit's Launch section
  - the new screenshots

  Then upload the TestFlight build with release-beta, with "What to Test" starting "PWUsage is now
  Grid Squirrel. Same app and same Tesla sign-in." Confirm each `asc` read-back matches.

## Operations

### Task 12: Domain redirects (Cloudflare) — DONE 2026-12-13

Done and verified with curl: all four hosts return 302 to `https://pwusage.fm.rodeo<path>?via=gridsquirrel`. The steps below are kept so step 2 can reverse them.

- [x] **Step 1:** For each zone (`gridsquirrel.app` `ecbbb557277b78415f2734ad7f56bcba`,
  `getgridsquirrel.com` `ccf4deabda746820a1966e15aebcb235`), PUT the
  `http_request_dynamic_redirect` entrypoint with one rule:
  - expression `true`
  - action `redirect`
  - `from_value.target_url.expression`: `concat("https://pwusage.fm.rodeo", http.request.uri.path, "?via=gridsquirrel")`
  - `status_code` 302
  - `preserve_query_string` false
- [x] **Step 2:** Verify with
  `curl -sI https://gridsquirrel.app/about https://www.getgridsquirrel.com/`. Expect `302` and
  `location: https://pwusage.fm.rodeo/about?via=gridsquirrel` (and `/?via=gridsquirrel`).

### Task 13: Manual hand-offs (user)

- Update the TRMNL marketplace listing name ("Grid Squirrel") and icon (`ink.svg` render) in the
  TRMNL account.
- The Tesla developer app name can't be renamed. The consent note from Task 5 and Task 10 covers
  it.
