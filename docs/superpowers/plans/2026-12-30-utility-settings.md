# Utility Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put bill start day and rate plans on one Utility settings page on iOS and web.

**Architecture:** On iOS, `TariffSheet` takes an optional billing cycle value. Settings passes it; the Bill and Solar System sheets don't, so they stay unchanged. The web page already combines both, so only its copy changes.

**Tech Stack:** SwiftUI, Swift Testing; Next.js, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-30-utility-settings-design.md](../specs/2026-12-30-utility-settings-design.md)

## Global Constraints

- Exact copy: "Utility", "Billing Cycle", "Bill start day", "Rate Plans".
- The web section id and URL stay `billing`.
- The first-run prompt and the Rate Plans sheets from Bill and Solar System don't change.
- `./cmd/ios-app/lint.sh` reports zero violations and the build has zero compiler warnings. Keep `TariffSheet.swift` under 400 lines (382 today).

## Review Focus

- Rate plans fail to load: Bill start day is still visible and opens its picker (Task 1, step 6).
- Rate plans finish loading while the day picker is open: the picker stays open (Task 1, step 6). The sheet is presented from `TariffSheet`'s outer view for this reason.
- Saving fails: the picker stays open with the existing error (Task 1, step 6).
- Rate Plans opened from Bill: title is still "Rate Plans", with no Billing Cycle section (Task 1, steps 1 and 6).
- An old `section=billing` link opens Utility (Task 2, step 1).

---

### Task 1: iOS Utility page

**Files:**
- Create: `cmd/ios-app/PWUsage/Views/Bill/TariffSheet+BillingCycle.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Bill/TariffSheet.swift`, `TariffSheetModal.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Settings/SettingsView.swift`, `SettingsNavigation.swift`, `BillingDayForm.swift`
- Modify: `cmd/ios-app/README.md:214`
- Test: `cmd/ios-app/PWUsageTests/SettingsNavigationTests.swift`, `PWUsageAppModelSiteHistoryTests.swift:159`

**Interfaces (produces):**
- `SettingsDestination.utility` replaces `.ratePlans` and `.billingDay`; `static let initial: SettingsDestination = .utility`
- `struct UtilityBillingCycle { let day: Int; let save: (Int) async throws -> Void }`
- `TariffSheet.billingCycle: UtilityBillingCycle?` (default nil) and `TariffSheet.title: String`
- `TariffSheetModal.billingDay`, id `"billing-day"`

- [ ] **Step 1: Write the failing tests** in `SettingsNavigationTests`. Replace the `.ratePlans` assertion with `.utility`, and change `[.ratePlans]` to `[.utility]` in `PWUsageAppModelSiteHistoryTests`.

```swift
@MainActor
@Test("Utility is the first settings page and is its own category")
func utilityIsInitial() {
    #expect(SettingsDestination.initial == .utility)
    #expect(SettingsDestination.utility.category == .utility)
}

@MainActor
@Test("Only Settings titles the page Utility; Bill still opens Rate Plans")
func utilityTitle() {
    let site = MobileSite(id: "home", name: "Oakridge", utility: "Demo utility")
    let actions = TariffTimelineActions.live(
        DashboardCoordinator(siteID: "home", api: DashboardPreviewAPI(mode: .normal), timerInterval: nil))
    let cycle = UtilityBillingCycle(day: 14, save: { _ in })
    #expect(TariffSheet(site: site, actions: actions, billingCycle: cycle).title == "Utility")
    #expect(TariffSheet(site: site, actions: actions).title == "Rate Plans")
}
```

- [ ] **Step 2: Run** `./cmd/ios-app/run-tests.sh --quick SettingsNavigationTests`. Expected: build fails because `utility` and `UtilityBillingCycle` don't exist.

- [ ] **Step 3: Add the Billing Cycle section to `TariffSheet`.**
  - `TariffSheet+BillingCycle.swift` holds `UtilityBillingCycle`, `title`, and a `billingCycleSection` view: a "Billing Cycle" heading above a card button showing `BillingDayPresentation.settingTitle`, `rowValue(day:)` and a chevron, with identifier `settings.billing-day`. Tapping sets `activeModal = .billingDay`.
  - When `billingCycle` is set, show the section first in the loaded scroll view, followed by a "Rate Plans" heading. In the loading and error states, show it above the existing content.
  - The `.billingDay` modal shows `BillingDaySettingsView` in a `NavigationStack` with a Cancel button.
  - Change `BillingDaySettingsView` to take `day: Int` instead of `site`. It still dismisses after a save.

- [ ] **Step 4: Update Settings.**
  - Replace both rows with one `NavigationLink` labelled "Utility", symbol `building.2`, identifier `settings.utility`; do the same in `SettingsCategories`.
  - `detail(.utility)` returns `TariffSheet` with `billingCycle: UtilityBillingCycle(day: site.billingDay, save: onSaveBillingDay)`, keeping `.id(site.id)`.
  - Use `.initial` wherever `.billingDay` was the fallback.
  - README line 214: "Settings → Utility → Bill start day changes it later." Update the `SettingsView` doc comment too.

- [ ] **Step 5: Run** `./cmd/ios-app/lint.sh`, then `./cmd/ios-app/run-tests.sh`. Expected: zero violations, zero warnings, all tests pass.

- [ ] **Step 6: Check in the simulator** on iPhone and iPad using the demo: the page layout, saving a day, and Rate Plans opened from Bill. Use a temporary local edit (never committed) to make the timeline load slow, then fail, and the save fail; confirm the first three Review Focus lines.

- [ ] **Step 7: Commit** `feat(ios): combine bill start day and rate plans under Utility`

### Task 2: Web names and docs

**Files:**
- Modify: `cmd/next-app/src/lib/site-settings.ts`, `src/components/site/BillingSettings.tsx`, `src/components/site/TariffList.tsx:390`, `src/components/BillingStartDayForm.tsx`, `src/app/support/page.tsx:51`
- Modify: `cmd/next-app/README.md:627`, `docs/voice-and-terms.md`
- Create: `cmd/next-app/src/lib/site-settings.test.ts`

- [ ] **Step 1: Write the failing test.**

```ts
import { expect, it } from 'vitest';
import { SITE_SETTINGS_SECTIONS, parseSiteSettingsSection, siteSettingsHref } from './site-settings';

it('names the billing section Utility and keeps its existing link', () => {
    expect(SITE_SETTINGS_SECTIONS.find(section => section.id === 'billing')).toEqual({
        id: 'billing', title: 'Utility', description: 'Billing cycle and rate plans',
    });
    expect(parseSiteSettingsSection('billing')).toBe('billing');
    expect(siteSettingsHref('home', 'billing')).toBe('/site/home?view=settings&section=billing');
});
```

- [ ] **Step 2: Run** `npm test -- --run src/lib/site-settings.test.ts` from `cmd/next-app`. Expected: FAIL on the title.

- [ ] **Step 3: Change the copy.**
  - `site-settings.ts`: title and description as tested.
  - Card titles: "Billing Configuration" → "Billing Cycle"; "Rate Plan" → "Rate Plans".
  - Field label: "Billing Cycle Start Day" → "Bill start day".
  - Support page: "open Site Settings, then Utility on the web, or Settings, then Utility on iPhone or iPad."
  - README: "links to Utility, Solar…".
  - Voice guide row: `| Utility | Billing and Rate Plans, Billing Configuration | The settings page for the billing cycle and rate plans |`

- [ ] **Step 4: Run** `npm run lint && npm run typecheck && npm test -- --run && npm run build`. Expected: all pass. Update any test that asserts the old copy.

- [ ] **Step 5: Commit** `feat(web): rename Billing and Rate Plans settings to Utility`
