# BillPricing

[PWUsageBilling](../../PWUsageBilling/README.md) owns billing cycles, pricing, the rate period
resolver, tariff models and energy flow days. Core re-exports these and owns the integrations below.

- Public rate setup rules choose the next step and normalize utility searches. The app owns picker state.
- `BillingDayRefresh` reconciles remote billing settings with current homes. The app model owns fetching and bill reloading.
- **Pricing**: today's
  TOU-netted cost projection (`TodayCostCalculator`), and Bill Outlook projections and shifts. The
  server builds the cycle bill; the app no longer assembles one.
- **Rate plans**: the timeline cache, tariff timeline validation, drafts and their write requests,
  schedule linking, season templates and pricing edits in `SeasonDraft+Editing.swift`,
  the rate plan history guide's walk-back, fixed comparison pairing and staging, Rate Plans polling
  and scroll targets. `TariffDayStrip` resolves half-hour schedule cells for saved plans and drafts.
- **Contracts**: tariff writes, public utility plans, Tesla Sync, rate plan reviews and selection
  (including 409 conflicts), AI handoff schema and pasted JSON validation.

`BillingAnchor` chooses the current billing month and clamps the configured day in each
month. Calendar and Temporal supply site-local dates. When editing this rule, regenerate
the Web module with `bash scripts/build-embedded-rules.sh` from the Web app.

**App side**

- `PWUsage/Models/Bill/`: observable editor, review and timeline models and network actions.
- `PWUsage/State/Home/DashboardCoordinator+Bill.swift`: fetches and caches the server bill.
- `PWUsage/Networking/PWUsageAPI+Tariffs.swift` and `+RatePlanSelection.swift`: transport.
- `Sources/PWUsagePresentation/Rates/` owns sheet routes, estimate prompts, tariff and fixed comparison rows,
  Tesla Sync messages and the shared buy and sell price format. Tests run in
  `Tests/PWUsageCoreTests/Presentation/Rates/`. Keep request sequencing and dismissal storage in app tests.
  `Energy/` presents the bill outlook and savings moves.
- `PWUsage/Views/Bill/`: the screens.

**Tests:** `Tests/PWUsageCoreTests/BillPricing/`. `Fixtures/BillPricing/` holds server-generated
timelines and flows that billing cycle, Savings and timeline tests read. Shared fixtures: `Support/TariffTimelineFixture.swift` and
`Support/RatePlanResponseFixture.swift`.

`RateScheduleRules` defines half-hour boundaries, schedule coverage, split choices, price
validation and request times for native and Web editors. Keep the file freestanding for
[Embedded Swift](../../../../../../next-app/README.md#shared-smart-shift-rules).
