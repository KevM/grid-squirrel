# SharedModels

Wire contracts and value types more than one domain or target uses:

- The live power contract (`MobileLiveContract.swift`: `MobileLivePowerResponse` for `/api/site/[id]/power`,
  `MobileHistoryRefreshStatus`, `ActiveLoadTiming` and `Period`). It is the client half of
  `cmd/next-app/src/lib/mobile-dashboard-contract.ts`: change both in the same PR.
- Full-history access (`HistoryAccess.swift`: the `{ version, access }` answer of `POST /activity`,
  `POST /history/opt-in` and `GET /history/access`, and the `FullHistoryAPI` protocol). It is the client half of
  `cmd/next-app/src/lib/full-history/history-access-contract.ts`: change both in the same PR.
- Solar analysis snapshots (`SolarAnalysisSnapshot.swift`), the client half of
  `cmd/next-app/src/lib/solar-analysis-contract.ts` and its Wasm results.
- The optional `/api/sites` Home admin notice key is for signed-in presentation only and omitted from offline snapshots.
- Site, bill and planning context contracts, and `MobileContractDecoder` (build one per response).
- `BatteryHoldValidation` re-exports PWUsageBatterySaver and translates validation errors for API callers.
- `PWUsageAPIError` and `AppUpdateRequirement` (HTTP 426 minimum-version gate payload).
- Billing day responses and the save protocol (`MobileBillingDay.swift`).
- [Billing](../../PWUsageBilling/README.md) supplies tariff timelines, metadata and energy flow days. This folder owns site day-record and backfill contracts (`SiteDaysResponse`,
  `SiteTodayRefreshResponse`),
  settled-year day files (`SiteDayYearFiles.swift`, the client half of
  `cmd/next-app/src/lib/day-year-files-contract.ts`) and the `Gzip` inflater they need (Apple platforms only),
  `TodayEnergySummary`, [day totals](../../PWUsageDayChart/README.md), Bill Outlook, [Smart Shift](../../PWUsageSmartShift/README.md) timeline consumers, and
  [SiteTimeZone](../../PWUsageCalendar/SiteTimeZone.swift), re-exported from PWUsageCalendar for Apple, Linux and Wasm builds.
  Load timing segments carry the billing tariff name when the server supplies it. Older cached
  timelines without that field still decode.
- Today's Energy snapshot (the widget's data, with its local `SiteDayRecord` projection, flow day, and solar forecast
  for the sparklines), `SiteStoreSnapshot` (per-site persisted primitives for the App Group `SiteStore`), and cost,
  the TRMNL device and screen contract, and the Connections contract (AI apps and integration tokens from
  `/api/oauth/grants`).

**App side**

- `PWUsage/Networking/`: transport and the API protocols.
- `Shared/`: `SiteStore` and the widget's snapshot store (app group, file protection), layout and presentation.

**Tests:** `Tests/PWUsageCoreTests/SharedModels/`.

`SiteCalendar` keeps Gregorian billing and Solar Health calculations in the site's local time.
Apple builds use Foundation's calendar and time zone. Wasm uses the host's `SiteTimeZone`
transitions and does civil-date arithmetic in GMT with FoundationEssentials.

[DayEnergyAccumulator](../../PWUsageDayChart/DayEnergyAccumulator.swift) sums raw Wh for native slots and Web archive samples. Each caller rounds once after accumulation.

`TrmnlScreenRotation` validates screen identity and count, keeps names in position order and follows selection through edits. The app editor owns saving and preview requests.

Site-day decoding tests run natively in `Tests/PWUsageCoreTests/SharedModels`.
`Support/SiteDaysFixture.swift` also feeds the simulator's history synchronization test.
