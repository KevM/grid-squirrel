# Using Grid Squirrel after disconnecting Tesla

Proposed December 16, 2026 · [Implementation plan](../plans/2026-12-16-disconnected-tesla.md)

## The promise

A homeowner disconnects in December, corrects last summer’s rates in February and returns in April to compare bills. They can sign in, see exactly when readings stopped, edit the rate plan and recalculate estimates for days with data. Their February visit extends retention. If they return after the readings expire, their rate plan still opens with all its dates and edits.

[PR #640](https://github.com/KevM/pwusage/pull/640) preserves sessions, membership and data but still directs site visitors to reconnect. This proposal replaces that gate for authorized saved data. It also supersedes the earlier suggestion to delete whole inactive accounts.

## Ownership

**Rate plan history belongs to the Grid Squirrel account.** Keep the complete timeline for each home, including the first Tesla import, utility estimates, manual entries, effective dates, sources, choices, verification, comparison plans and version references. An import records where a plan came from. It confers no authority to overwrite it.

- Allow account owners to view, add, correct and compare plans without Tesla or any readings. Recalculate bills only where readings exist. Keep Check Tesla and Sync to Tesla unavailable until authorized.
- Preserve separate timelines for different homes, even when the same account connects both. A shared home keeps its existing collaborative timeline and permissions. Disconnecting a member never forks or erases it.
- Preserve the account’s saved plan independently of the Tesla site identifier. If a sole owner loses the site mapping, keep a private, editable saved plan under Account. Offer explicit reuse for a newly verified home. Never attach a former owner’s data by hardware match. For shared homes preserve each contributor’s own saved work privately on departure. Never copy other members’ private data or grant continuing access to the shared timeline.
- Keep [append-only versions](../../../DesignDecisions.md#2-append-only-tariff-versioning) and stable billing references. A reconnect may suggest a differing Tesla plan for review. It may never silently replace a saved period. Backfilled readings use the saved plan effective on each date.
- Explicit account deletion removes private plans under the existing deletion policy. A shared home retained by other members keeps its timeline. Separate any future account inactivity policy from Tesla retention.

## Access and freshness

Resolve identity, home access and availability separately on the server. Preserve sign-in, email confirmation, membership checks and sign-out. Keep onboarding for people with no provider connection, usable configuration or saved data. A home with a working provider can have no Tesla identity. A missing Tesla subject alone cannot distinguish a legacy account from a new one.

| Situation | What the user sees |
| --- | --- |
| Connected, delayed readings | Existing freshness treatment. No retention clock. |
| User disconnected | Neutral confirmation and saved history. No reminder campaign. |
| Tesla authorization lost | Warning, reconnect action and one transactional email per confirmed loss. |
| Shared home with another working connection | Continue collection. Show personal status on Account. Show current data only to independently authorized viewers. |
| Readings expired | “Your saved energy readings have expired. Your rate plans are still here.” Offer Rate plans and Reconnect Tesla. |

Attempt shared connection repair before declaring collection stopped. A working credential for collection never authorizes a viewer. Require current independent home access for new shared readings. Where Tesla was the only proof, freeze access at the last verified cutoff and block shared writes until reverified. Apply the cutoff to aggregates, exports, integrations and caches too. Removed members lose home access entirely. If the server cannot enforce the boundary, withhold the affected data. A sole owner can still manage private plans.

## What appears and when

**Before disconnect.** Identify affected readings per home and distinguish those that can continue through another member or provider. For a sole home, show the following once the retention policy is live.

> **Disconnect Tesla?**
>
> This home will stop receiving Tesla readings. Solar forecasts can still update if you’ve set them up. You can still view saved readings and edit your rate plans. After six months away while disconnected, your saved readings may be deleted. We’ll email you first. Your rate plans stay in your account.
>
> Cancel · Disconnect Tesla

Keep #640’s Battery Saver guard. If a start is in progress or disconnect would strand a reserve change, keep credentials, explain the block and link to Battery Saver. Let the user end the session, wait for confirmed restoration and retry. Never report success on a blocked attempt. If Tesla has already revoked access and restoration fails, warn the user to check their reserve in Tesla immediately.

**Immediately after success.** Stay signed in. Account shows the disconnect date, affected homes, last reading per home, Reconnect Tesla, optional Tesla consent revocation and Delete account. Offer View saved history. Recheck other open views on focus, foreground and normal refresh. Reconnecting requires the same Tesla identity. Keep the last reading visible until a fresh sample arrives.

**On every affected view.** Show a compact persistent message, without a blocking dialog. Use the home’s local time and actual last sample. Omit the timestamp if no reading exists. Example for a stopped home:

> **Tesla disconnected**
> Last reading Dec 16, 2026 at 10:42 AM. Reconnect Tesla to get new readings.
> Reconnect Tesla · View last recorded day

For an unexpected loss use “Grid Squirrel lost access to Tesla.” For a viewer whose access is frozen, say “Reconnect Tesla to see newer readings.” Never disclose the activity of other members. Show the deadline and Keep my readings during the notice period.

- Web and iOS open on useful saved history when Today is empty. Stop live animation and label battery values with their time. Leave gaps, mark incomplete totals, and exclude missing intervals from comparisons. A real zero remains zero.
- Suspend dependent Smart Shift suggestions, forecasts, alerts and controls. Enforce restrictions on APIs, scheduled work and shortcuts. Keep historical calculations and independent account features available.
- Widgets show a dated snapshot or reconnect prompt on their next refresh. Clear expired or unauthorized caches when the device learns of the change. Offline views always carry the original timestamp.

## TRMNL works with the home’s available data

A homeowner disconnects Tesla at night. Tomorrow the display still shows a fresh solar forecast from the saved panel layout and weather. It says “Solar forecast” and “Live readings unavailable.” No flat line implies zero production. If Enphase later supplies measured solar, the chart can show actual production alongside the estimate. If FranklinWH supplies battery charge, the display can show that independently. These are examples for future integrations.

1. Verify installation, plugin credentials, account status, email and current home permissions first. Preserve setup, relink and confirmation screens. An authorized display can use a saved layout without Tesla. Never expose location-derived forecasts after access to that layout ends.
2. Resolve each configured section separately. Check solar forecast, measured solar, home use, grid flow, battery charge and billing coverage independently. A missing provider affects only the values it supplies. Select one authorized source per measurement and interval to avoid double counting. Keep provider-specific recovery in Account.
3. With the energy chart enabled, keep refreshing forecasts on demand while the layout and weather are usable. Preserve attribution and local time. Use the uncorrected estimate when recent actuals are unavailable. Show permitted measurements only through their cutoff. Omit unavailable tiles and reflow remaining sections. Never enable a chart the user turned off.
4. If something useful remains, keep it visible. Label stale measurements with their own times. Never suggest reconnecting Tesla on a home that never used it. If weather is temporarily unavailable, show other sections or a retry state. Missing setup, night and provider outages alone never trigger reauthorization.
5. Use a full-screen QR only when authorization blocks all useful selected content. For a sole Tesla issue say “Scan to reconnect Tesla.” For multiple providers say “Scan to manage connections.” Route through /continue to /account with sign-in and explicit action, encoding no secrets or home identifiers. Restore sections on the next successful poll without reinstalling.

The same availability rules apply to preview and device polls. This work adds no new provider integration and requires no general provider framework.

## Six months for readings

Ninety days can erase data between seasons. Six calendar months gives occasional users more time while limiting abandoned storage. Twelve months better accommodates annual visitors but doubles that window. Backfill can recover some Tesla history subject to availability, opt-in and processing limits. Never promise full restoration.

**Scope the first release to sole-member homes.** Exclude shared homes from automated expiry until every affected member can be notified and protected. Start a fresh clock on transition to sole membership. A live measurement source from any provider blocks home-wide expiry. A weather forecast alone does not. Keep the layout and forecast service after readings expire, invalidating corrections derived from deleted readings. Leave existing zero-member cleanup separate. Protect saved plans before any site cleanup.

1. Start at the latest of policy activation, confirmed continuous loss of the last usable connection, start of sole ownership and last intentional account activity. Use the recorded disconnect or confirmed revocation time. Hold uncertain cases for review. Add six calendar months in UTC, clamping to month end.
2. Count interactive sign-in, intentional authenticated navigation, edits and confirmed Keep my readings. Exclude prefetch, polling, silent session renewal, widgets, email scanners and integrations. A visit restarts the six months for all the account’s affected homes. Reconnection cancels expiry.
3. Email the verified owner 30 days and 7 days before expiry. Name the home, exact deadline, what stays, how to keep readings and how to reconnect. Link to a signed-in confirmation. Opening an email link alone never changes state. Offer a download of saved readings before expiry. Never use a marketing subscription as the delivery mechanism.
4. Require both successful notices and the full warning intervals. Delay the deadline and communicate the revised date if necessary. Hold on missing email, bounce, uncertain delivery, active Battery Saver, membership change or conflicting work. Recheck eligibility immediately before deletion.
5. Expire only that home’s readings, archived copies, live snapshots and derived energy summaries. Reset coverage for future backfill. Preserve account, home, membership, jobs, settings and rate plans. Backups age out normally. Prevent restored backups or stale worker retries from republishing expired readings.

## Release boundaries

Ship saved access and plan preservation before any expiry. Align Account, confirmation, email and privacy copy with the behavior actually enabled. The current privacy page promises history until account deletion. Review applicable Tesla terms and privacy commitments, notify affected users prospectively and give existing accounts a full new window before enabling expiry. No retroactive purge. Track dry-run counts, notice failures, holds and cleanup failures without logging readings or addresses.
