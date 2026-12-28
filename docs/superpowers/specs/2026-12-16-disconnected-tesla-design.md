# Sharing a Home and disconnecting Tesla

Proposed December 16, 2026 · [Implementation plan](../plans/2026-12-16-disconnected-tesla.md)

## The promise

A homeowner disconnects in December, corrects last summer’s rates in February and returns in April to compare bills. They can sign in, see exactly when readings stopped, edit the rate plan and recalculate estimates for days with data. Their February visit extends retention. If they return after the readings expire, their rate plan still opens with all its dates and edits.

[PR #640](https://github.com/KevM/grid-squirrel/pull/640) preserves sessions, membership and data but still directs site visitors to reconnect. This proposal replaces that gate for authorized saved data. It also supersedes the earlier suggestion to delete whole inactive accounts.

## Home, Utility Service and Energy System

Revised December 25, 2026. A Home can have several independent systems. For example,
[Tesla’s installation guidance](https://www.tesla.com/support/energy/powerwall/learn/system-design)
describes splitting a 400 A service into two 200 A systems. Tesla’s
[registration instructions](https://energylibrary.tesla.com/docs/Public/EnergyStorage/Powerwall/2/TroubleshootingManual/SetupAndInstall/en-us/GUID-4E06E00E-FB85-4AD9-B966-9A39E389AC4A.html)
call for separate Tesla sites for those systems. The household might still receive a single bill.

```text
Home
├── Memberships → Accounts
├── Utility Service A → rate plan history A
│   ├── Energy System 1 → System Connections
│   └── Energy System 2 → System Connections
└── Utility Service B → rate plan history B
    └── Energy System 3 → System Connections

Account → Provider Connection → one or more System Connections
```

| Concept | Responsibility |
| --- | --- |
| Account (existing `User`) | Sign-in, sessions and ownership of provider grants. |
| Home | A physical property with its own stable ID, shared settings and one or more Utility Services. |
| Membership | One Account’s access to a Home. Role (Admin or Member) determines permissions. Basis (explicit or Tesla-verified) determines how access persists. New creators are explicit Admins. Only explicit members can become Admins. |
| Utility Service | A billing and metering boundary within one Home. Owns the billing cycle and rate timeline for one or more Energy Systems. |
| Energy System (existing `Site`) | An independently monitored installation, such as solar only, battery only or both. Owns telemetry, archives, equipment settings and control targets. Multiple batteries can form one system. |
| Provider Connection | One Account’s authorization with a provider. Only its owner can authorize, reconnect or disconnect it. One grant can serve several systems across Homes. |
| System Connection | Maps a Provider Connection to a specific Energy System using the account’s provider resource ID, such as `tesla_energy_site_id`. Several members can supply alternate mappings for the same system. |

Reserve “site” for provider terminology and legacy identifiers. Keep existing `Site.id` values,
API routes, archive keys and client references stable. Give each legacy system a separate Home
and Utility Service initially. These are provisional groupings. Shared accounts, addresses,
hardware matches and provider IDs alone prove neither common billing nor permission to share.

### One-time legacy account cutoff

At migration cutover, identify existing accounts with confirmed lost Tesla authorization
and only expired Tesla-based access. Freeze that list once. A temporary provider failure,
expired proof alone or lack of a personal Tesla connection does not qualify an account.
Preserve explicit memberships, invitations and other members’ access. Later disconnects
follow the normal reconnect rules.

Returning legacy users start fresh after successful Tesla authorization and equipment
discovery. Even the same Tesla identity, resource ID or Powerwall cannot restore the old
Home, Admin role, settings or readings. Give the new setup separate records and archive
keys. Download available readings directly from Tesla under normal onboarding and
full-history opt-in rules. If a retired system ID belongs to another account or its
ownership record is missing, keep the discovery-time cutoff for that ID.
Keep prior data isolated under existing retention and deletion rules. This decision does
not authorize bulk deletion or bypass account identity checks.

### System behavior

**Collection and controls.** Select an eligible connection independently for each Energy System.
Failover for one system cannot switch another. Members can offer verified connections and Admins
can manage selection. Commands require the caller’s own authorization for the target system.
A solar-only system has no battery controls.

**Billing.** Keep one [append-only timeline](../../../DesignDecisions.md#2-append-only-tariff-versioning)
per Utility Service, including imports, effective dates, manual edits, verification, comparisons
and stable billing references. Members can view it and Admins can edit it offline. Reconnect
offers differing rates for review. Backfill uses the rates effective on each date. Member departure,
account deletion with a surviving Home and reading expiry preserve the timeline. Home deletion
removes its services and timelines. No separate personal library.

For systems behind one meter, establish coverage and overlap before combining readings.
Use an authoritative meter or verified non-overlapping flows aligned by interval. Apply tariff
netting and fixed charges once per service. Keep separately billed meters independent. When
coverage is unknown or incomplete, label the gap and show system data separately.

## Joining a Home

**For a single-system Home, verified overlap grants conditional Membership.** When B connects independently, match the hardware and verify that B and an existing connected member currently have access to that resource. Reuse the Energy System, record B’s own System Connection and add B as a Member. Keep a healthy existing connection selected. No approval queue. Show B “You joined Maple House through Tesla. Your access depends on your Tesla connection unless a home admin confirms it.”

A match without verified overlap cannot expose the existing Home. Preserve the ownership-change safeguards. Retry inconclusive checks without disclosing a match. If A has already disconnected, A can invite B explicitly and B can attach a verified connection to that Home. Never merge histories automatically. Repeated discovery preserves existing explicit access and roles.

**Before grouping systems**, review the resulting audience and resolve conditional memberships.
Until a broader policy is approved, require explicit Home access for a multi-system Home.
A verified connection to one system must never expose another system’s readings or bill.
Block grouping while it would silently expand access or strand an existing member.

**Notify each Home admin once per new conditional join.** The person whose connection currently fetches data can change. Only an Admin can decide who stays. Send a transactional email to verified Admin addresses and show the same event in Home Settings → Members.

> **Alex joined Maple House through Tesla**
>
> Tesla verified that Alex (alex@example.com) has access to this home. Alex can now view its readings and history.
>
> No action is required. If Alex loses Tesla access, access to this home will stop. You can remove Alex now or confirm access so it continues without Tesla.
>
> **Review members**

The link opens the signed-in Members page. Opening an email never changes membership. Show the basis beside each name and make the consequences of both actions clear.

| Admin choice | Result |
| --- | --- |
| Do nothing | B keeps conditional access only while verified. Time and silence never make it permanent. |
| Confirm access | After confirmation B has explicit Member access independent of Tesla. No change to role or credentials. |
| Remove member | Revoke Home access and stop using B’s connection here. Block automatic rejoining even on a new Tesla ID. Only an Admin can readmit B explicitly. Other Homes and Tesla permissions are unaffected. |

**Invite member** lets an Admin invite a verified email address. Acceptance by that signed-in account grants explicit Membership without equipment credentials. Existing conditional members can be confirmed directly. Members may leave. Only Admins manage membership, edit shared settings and rates or delete a Home. Equipment actions additionally require separate authorization.

## When access changes

- If conditional B disconnects or Tesla confirms lost access, suspend all B’s access to this Home, including history. Explain that B can reconnect or ask an Admin for an invitation. Revalidate before resuming. A temporary provider error gives no evidence of removal. Respect a bounded verification lifetime and withhold access when proof expires. Admin removal overrides every automatic path.
- If explicit Admin A disconnects, B’s eligible connection can keep updating that Energy System. A continues to see current data. Switching from A’s Tesla ID 1001 to B’s 2002 changes only the mapping used for requests. B’s conditional access still depends on B’s own verification.
- If A deletes their account, remove A’s grants and memberships. B supplies their own connection if needed. Offer transfer to an accepting explicit member before the last Admin leaves. Never promote a conditional member automatically. If account deletion leaves no Admin, preserve the shared Home, restrict administration and require verified recovery. Allow account deletion to proceed. Last-member deletion follows the existing deletion flow.
- On sale, a new owner gets a separate Home without the former household’s history. Explain to Admins that explicit members retain access until removed even if removed in Tesla.

## Access and freshness

Resolve identity, home access and availability separately on the server. Preserve sign-in, email confirmation, membership checks and sign-out. Keep onboarding for people with no provider connection, usable configuration or saved data. A home with a working provider can have no Tesla identity. A missing Tesla subject alone cannot distinguish a legacy account from a new one.

| Situation | What the user sees |
| --- | --- |
| Connected, delayed readings | Existing freshness treatment. No retention clock. |
| Explicit member disconnected | Neutral confirmation and saved history. No reminder campaign. |
| Tesla authorization lost | Warning, reconnect action and one transactional email per confirmed loss. |
| Shared home with another working connection | Continue collection. Show personal status on Account. Show current data only to independently authorized viewers. |
| Readings expired | “Your saved energy readings have expired. Your rate plans are still here.” Offer Rate plans and Reconnect Tesla. |

Check current Membership on every surface, including cached responses, exports, integrations and devices. Attempt connection repair per Energy System. A healthy system cannot mask a stopped sibling. Show the saved-data experience below only to authorized members. Before a conditional member disconnects, name the Homes they will lose access to and explain how to request explicit access.

## What appears and when

**Before disconnect.** Identify affected readings per home and distinguish those that can continue through another member or provider. For an explicit Admin with no other members, show the following once the retention policy is live.

> **Disconnect Tesla?**
>
> This home will stop receiving Tesla readings. Solar forecasts can still update if you’ve set them up. You can still view saved readings and edit your rate plans. After six months away while disconnected, your saved readings may be deleted. We’ll email you first. Your home keeps its rate plans.
>
> Cancel · Disconnect Tesla

Keep #640’s Battery Saver guard. If a start is in progress or disconnect would strand a reserve change, keep credentials, explain the block and link to Battery Saver. Let the user end the session, wait for confirmed restoration and retry. Never report success on a blocked attempt. If Tesla has already revoked access and restoration fails, warn the user to check their reserve in Tesla immediately.

**Immediately after success.** Stay signed in. Account shows the disconnect date, affected homes, Reconnect Tesla, optional Tesla consent revocation and Delete account. Offer View saved history and timestamps only for Homes the user can still access. Recheck other open views on focus, foreground and normal refresh. Reconnecting requires the same Tesla identity. Keep the last reading visible until a fresh sample arrives.

**On every affected view.** Show a compact persistent message, without a blocking dialog. Use the home’s local time and actual last sample. Omit the timestamp if no reading exists. Example for a stopped home:

> **Tesla disconnected**
> Last reading Dec 16, 2026 at 10:42 AM. Reconnect Tesla to get new readings.
> Reconnect Tesla · View last recorded day

For an unexpected loss use “Grid Squirrel lost access to Tesla.” For suspended conditional access, replace the Home view with “Reconnect Tesla or ask a home admin to invite you.” Never disclose the activity of other members. Show the deadline and Keep my readings during the notice period.

- Web and iOS open on useful saved history when Today is empty. Stop live animation and label battery values with their time. Leave gaps, mark incomplete totals, and exclude missing intervals from comparisons. A real zero remains zero.
- Suspend dependent Smart Shift suggestions, forecasts, alerts and controls. Enforce restrictions on APIs, scheduled work and shortcuts. Keep historical calculations and independent account features available.
- Widgets show a dated snapshot or reconnect prompt on their next refresh. Clear expired or unauthorized caches when the device learns of the change. Offline views always carry the original timestamp.

## TRMNL works with the home’s available data

A homeowner disconnects Tesla at night. Tomorrow the display still shows a fresh solar forecast from the saved panel layout and weather. It says “Solar forecast” and “Live readings unavailable.” No flat line implies zero production. If Enphase later supplies measured solar, the chart can show actual production alongside the estimate. If FranklinWH supplies battery charge, the display can show that independently. These are examples for future integrations.

1. Verify installation, plugin credentials, account status, email and current home permissions first. Preserve setup, relink and confirmation screens. An authorized display can use a saved layout without Tesla. Never expose location-derived forecasts after access to that layout ends.
2. Resolve each configured section separately. Check solar forecast, measured solar, home use, grid flow, battery charge and billing coverage independently. A missing provider affects only the values it supplies. Select one authorized source per measurement and interval to avoid double counting. Keep provider-specific recovery in Account.
3. With the energy chart enabled, keep refreshing forecasts on demand while the layout and weather are usable. Preserve attribution and local time. Use the uncorrected estimate when recent actuals are unavailable. Show only measurements the display is authorized to read. Omit unavailable tiles and reflow remaining sections. Never enable a chart the user turned off.
4. If something useful remains, keep it visible. Label stale measurements with their own times. Never suggest reconnecting Tesla on a home that never used it. If weather is temporarily unavailable, show other sections or a retry state. Missing setup, night and provider outages alone never trigger reauthorization.
5. Use a full-screen QR only when authorization blocks all useful selected content. For a sole Tesla issue say “Scan to reconnect Tesla.” For multiple providers say “Scan to manage connections.” Route through /continue to /account with sign-in and explicit action, encoding no secrets or home identifiers. Restore sections on the next successful poll without reinstalling.

The same availability rules apply to preview and device polls. This work adds no new provider integration and requires no general provider framework.

## Six months for readings

Ninety days can erase data between seasons. Six calendar months gives occasional users more time while limiting abandoned storage. Twelve months better accommodates annual visitors but doubles that window. Backfill can recover some Tesla history subject to availability, opt-in and processing limits. Never promise full restoration.

**Evaluate each Home independently across all its Energy Systems.** Require six months without any active measurement connection and without intentional activity by any current member. Keep shared expiry disabled until every affected member can be notified. Forecast demand alone does not count. Preserve layout and invalidate corrections based on expired readings. Keep zero-member cleanup separate.

1. Start at the latest of policy activation, confirmed continuous loss of the last usable connection, last membership change and most recent intentional activity across members. Use the recorded disconnect or confirmed revocation time. Hold uncertain cases for review. Add six calendar months in UTC, clamping to month end.
2. Count interactive sign-in, intentional authenticated navigation, edits and confirmed Keep my readings. Exclude prefetch, polling, silent session renewal, widgets, email scanners and integrations. A visit restarts the six months for all the account’s affected homes. Reconnection cancels expiry.
3. Email every current authorized member 30 days and 7 days before expiry. Name the home, exact deadline, what stays, how to keep readings and how to reconnect. Link to a signed-in confirmation. Opening an email link alone never changes state. Offer a download of saved readings before expiry. Never use a marketing subscription as the delivery mechanism.
4. Require both successful notices for each recipient and the full warning intervals. Delay the deadline and communicate the revised date if necessary. Hold on unresolved membership, missing Admin, missing email, bounce, uncertain delivery, active Battery Saver, membership change or conflicting work. Recheck eligibility immediately before deletion.
5. Expire only that home’s readings, archived copies, live snapshots and derived energy summaries. Reset coverage for future backfill. Preserve account, home, membership, jobs, settings and rate plans. Backups age out normally. Prevent restored backups or stale worker retries from republishing expired readings.

## Release boundaries

Ship membership enforcement, saved access and Utility Service rate plan preservation before any expiry. Align Account, confirmation, email and privacy copy with the behavior actually enabled. The current privacy page promises history until account deletion. Review applicable Tesla terms and privacy commitments, notify affected users prospectively and give existing accounts a full new window before enabling expiry. No retroactive purge. Track dry-run counts, notice failures, holds and cleanup failures without logging readings or addresses.
