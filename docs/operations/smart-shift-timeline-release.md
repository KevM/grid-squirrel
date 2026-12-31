# Smart Shift timeline release check · December 31, 2026

Internal candidate for [#806](https://github.com/gridsquirrel/grid-squirrel/issues/806).
Keep `EV_TIMELINE_ENABLED` off outside the internal sandbox until the remaining checks pass.
See the [release plan](../plans/2026-12-30-smart-shift-event-timeline.md#slice-5--release)
and [monitor and rollback procedure](observability.md#smart-shift-event-timeline-806).

## Acceptance evidence

1. **Busy week** — The December 8 UTC fixture starts at 68%. Thirteen displayed drives
   include three linked pairs. The two home sessions start at 48% and 42% and end
   at 80%. Thursday ends at 57%. Friday's drive leaves 22% outside the three days.
2. **Skip and move** — Skipping Tuesday entirely leaves 10% on Wednesday before the
   next session. Tests also cover moving the 20:00 session to 16:00, restoring it,
   stale hover callbacks, stable drag targets and a disabled preview. The planner
   excludes chained absences from eligible windows. The skip action offers a later
   feasible charge first. Hovering leaves the demo bill, jobs, forecast and reminders
   unchanged. Completing an edit immediately saves the choice on this device and
   updates enabled reminders. Saved-plan tests cover reopening, moving, skipping,
   undoing and replacing reminders. The saved payload excludes map coordinates,
   place labels, tokens and transient edit keys.
3. **Daytime** — The Chicago planner regression holds demand constant at 35.9 kWh
   delivered from the wall to reach 80%. A 50 kWh on-peak export cushion favors
   9:20 AM at $1.39 with either 0 or 8 kW forecast solar. Without a cushion, 8 kW
   still favors daytime and 0 kW shifts the charge to 8 PM at $3.69. Other tests
   cover shared credits, tariff changes, midnight, DST and billing boundaries.
   These are local planner fixtures, not deployed prices.
4. **Navigation** — Simulator tests cover the separate All Trips list, full-screen
   map, day selection, return state, repeated destinations, nearby pin spacing,
   four drives fitting the default panel, immediate grouping during a pending edit
   and expiration of trip undo. Combining and separating trips preserve every card
   when the sync replaces trip IDs before the new projection arrives. Anonymous
   driving has no personal event ID.
5. **Presentation** — The iPhone 17e and iPad mini simulator runs each generated
   eight PNGs from `TimelineReleaseTests/layouts` at 375, 812, 820 and 1180 points.
   Two additional renders pair daytime and overnight charges in light and dark mode.
   The light timeline captures use Large text. Dark captures use Accessibility 2 with two
   days folded. Review found a truncated savings explanation. After the fix, the
   375- and 820-point large-text examples wrap the sentence. These are static
   renders. The earlier 0.5-point maximum gauge offset measurement predates the
   final styling changes. A separate full-page regression at 874 × 402 points
   reproduced the split scroll under the phone toolbar, then verified a single
   full-width scroll view containing both the answer and the timeline.

## Verification

| Check | Result |
| --- | --- |
| Web lint, typecheck and production build | Passed. Built in an isolated copy to keep the device sandbox available. |
| Web suite | 5,678 passed, 1,012 skipped |
| Disposable PostgreSQL hold suite including related repositories | 408 passed, 1 skipped (local S3Mock erasure) |
| Disposable PostgreSQL membership and isolation suite | 122 passed |
| iOS lint and optimized simulator build | Passed |
| PWUsageCore | 1,004 passed |
| Full iPhone simulator suite | 2,015 passed |
| iPad simulator release, page, itinerary, demo, map reuse, title menu, charge appearance, trip editing, timeline model, quiet day and routing suites | 101 passed |

The targeted suites overlap the broader suites. Do not sum these counts.
The sandbox returned 404 with reason `disabled` before the daily page was removed.
Re-enabling the flag and relaunching restored 200 responses. The current client
keeps the timeline layout and offers Retry when the endpoint is disabled.
Automated cases cover 404, 405, 503, expiry, stale responses and rollback during
a preview. The disabled flag does not require a database rollback.

## Phase 5 beta review · December 31, 2026

On `e084e98`, the tester confirmed on iPhone that combining and separating
trips preserved scroll position and the timeline no longer flashed after
recalculation.

The final targeted rerun passed 82 tests each on iPhone 17e and iPad mini
simulators. Coverage included reminder replacement and restoration, missing
map coordinates, trip edits, charge adjustments, Reduce Motion, accessibility
labels and recovery after an unavailable forecast. These checks overlap the
suites above. VoiceOver speech and lock-screen delivery still need hardware.

The local web rerun passed 105 planner and timeline tests and 11 route tests,
including a simulated projection failure. The seven-day Axiom query ending
December 31 at 21:27 UTC found no Preview `ev.timeline.*` events, so there
was no latency or error-rate baseline for alert tuning.

## Before wider rollout

- [ ] On hardware, repeat cold launch, rotation with a card expanded, VoiceOver,
      Reduce Motion, touch targets, adjacent drag targets and picker parity.
      Check reminder delivery after relaunch and restoration.
- [ ] Verify embedded POI sheets, swiping, day selection, map return and trip edits
      with an applied choice. Include missing maps and an overnight absence.
- [ ] Run an older client against the new service and the new client against an
      actual pre-route service. Check the unavailable outlook and Retry after recovery. Verify rollback with an active override and check
      the local reminder state after recovery.
- [ ] Repeat the pricing comparison on the release service. Exercise a controlled
      projection failure in an isolated Preview with synthetic data and verify the
      trace and recovery. The seven-day Axiom query returned no Preview timeline
      events. All three monitors are in use. Leave monitoring unchanged until
      representative latency, fallback and stale rates are available.

Keep #806 open until this evidence is recorded. Destination weather is tracked
separately in [#903](https://github.com/gridsquirrel/grid-squirrel/issues/903).
