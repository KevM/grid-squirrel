# TRMNL displays

[Screen configuration](domain/trmnl-component-config.ts) owns toggle aliases, screen creation and the bill and timing preset shared with the demo. It normalizes stored selections and rotation. [Rendering](presentation/renderer.ts) uses a [render context](presentation/types.ts) for full, half and quadrant layouts. Keep rendering independent of database access, requests and Tesla refreshes.

The [preview document](presentation/trmnl-preview-document.ts) wraps the same markup for the [live preview](components/TrmnlLivePreview.tsx) and [demo](presentation/demo-screen.ts). Run the renderer tests and compare the full-screen snapshot when changing markup.

## Installations and settings

[Device projection](server/trmnl-devices.ts) filters by installer and supplies the same [device contract](contracts/devices.ts) to web settings and the devices API. Client components only need the current screen, connection date and identifiers. Keep pending rows, credentials and provider JSON on the server. UUID and site lookups select metadata by default. Only request tokens when verifying credentials, so an unreadable token cannot block the device list.

[Authentication](../../../../../Authentication.md#workflow-2-trmnl-install-and-configuration) covers setup and callback verification. [Installation reads](server/installation-reads.ts) and Live Activities share [installation access](../../lib/installation-access.ts). [Pending lookups](server/pending-installations.ts) bound loose candidates by age. [Settings](server/installation-settings.ts) owns updates and credential-checked uninstall. [Installation setup](server/installation-setup.ts) owns atomic claims and webhook metadata. Keep plugin reservations and the display ownership check there so every linking path applies the same rules. Preserve the [loose pending flow](../../../../../DesignDecisions.md#3-loose-pending-trmnl-installation-flow) across webhook retries.

## Charts

Full and half screens convert five-minute readings through [power series](../../lib/today-power-plot.ts).
[Energy plot](presentation/energy-plot.ts) projects the full-screen paths in kilowatts. Paired mashups share one time axis.
[Energy paths](presentation/charts.ts), [battery charts](presentation/soc-chart.ts) and mashups share [site-local ticks](presentation/chart-axis.ts). The battery line uses [centered smoothing](../../lib/soc-chart.ts). Glyphs use measured checkpoints.

## Dashboard readings

[Usage aggregation](domain/tou-aggregation.ts) groups bill periods for the display using [Billing’s shared usage buckets](../billing/domain/usage-buckets.ts). Keep versions distinct until pricing and prefer embedded schedules when IDs overlap. [Bill labels](presentation/display-bill.ts) distinguish unavailable totals from zero. [Battery selection](domain/battery-reading.ts) checks both source and cache age, then tries the latest stored row and chart samples in order. Only current live power determines charging direction.

The [markup route](../../app/api/trmnl/markup/route.ts) owns authorization, response headers and background refresh scheduling.
[Display reads](server/load-display.ts) fetch stored data concurrently and use the nonblocking forecast path.
[Freshness](domain/display-freshness.ts) checks the latest observed energy interval separately from cached
live status. Schedule eligible refreshes before returning [recovery markup](server/recovery-markup.ts).
Only a dashboard needs [render context assembly](server/build-display.ts). It reuses those same readings
for billing, load timing and all four layouts. Only verified device renders count as activity.

## Screen previews

[ScreenPreview](components/ScreenPreview.tsx) loads saved settings immediately in Connections.
Each editor card debounces its own configuration changes. Keep cards keyed by screen ID so
moving a screen or changing zoom can reuse its preview. Switching homes clears the old image
and cancels outstanding work. The markup endpoint remains the sole source of rendered HTML.

## Managing a display

The manage route passes the display identifiers to [ManageDisplay](components/ManageDisplay.tsx).
It owns launch, recovery and loading. Mount a fresh editor when the display UUID changes.
[ScreenEditor](components/ScreenEditor.tsx) saves the selected home and rotation. [Screen drafts](domain/screen-draft.ts) keep selection and edits together. [Screen rotation](components/ScreenRotation.tsx) handles drag feedback and keyboard focus. It and the
[manage client](components/trmnl-manage-client.ts) use the same [rotation rules](domain/screen-order.ts)
for pointer drops, keyboard moves and saved labels. Only show save confirmation for the submitted
home and screen list.
