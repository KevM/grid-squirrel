# Smart Shift timeline release check · December 31, 2026

Internal candidate for [#806](../plans/2026-12-30-smart-shift-event-timeline.md#slice-5--release).
Keep the switch off outside the internal sandbox. Follow the
[monitor and rollback procedure](observability.md#smart-shift-event-timeline-806).

## Walkthrough evidence

1. **Busy week** — The December 8 UTC example starts at 68%. Thirteen displayed drives
   include three linked pairs. The two home sessions start at 48% and 42% and end
   at 80%. Thursday ends at 57%. Friday's drive leaves 22% outside the three days.
2. **Skip and move** — The simulation model reaches 10% on Wednesday after skipping
   Tuesday, retains the second session key, undoes the skip, moves 20:00 to 16:00
   and restores the recommendation. A disabled preview clears the change and retires its baseline.
   The hero identifies moves and skips immediately, and the title bar retains the preview
   label when scrolled. Check this on the phone with two adjacent drag targets when
   available. Simulator tests cover late hover callbacks and stable row heights.
   Service tests exclude chained absences from home windows. The demo bill, jobs,
   forecast and notification requests matched during a candidate preview. The encoded
   saved plan round-tripped without coordinates, place labels, tokens or edit keys.
3. **Daytime** — Planner tests cover banked daytime exports, rate changes, shared
   credits, depleted balances and a billing boundary. Projection tests cover midnight
   and daylight saving time. The demo costs are illustrative. Repeat the paired
   cloudy-day comparison with equal delivered energy on the release server.
4. **Navigation** — Simulator tests cover map layout, repeated stops, day selection,
   return state and trip edits. Anonymous driving uses six points without an event ID.
   Still check the complete map swipe, return and edit sequence with a temporary
   choice on hardware, including unavailable maps and an overnight absence.
5. **Presentation** — Run the Debug TimelineReleaseTests suite on iPhone and iPad.
   Its layouts test attaches eight full-content PNGs to the Xcode result bundle.
   The iPhone 17e and iPad mini simulators ran the suite. At 375, 812, 820 and
   1180 pt widths, the second charge is expanded. Wide layouts fold Tuesday.
   Accessibility 2 dark captures fold Tuesday and Thursday to fit the render surface.
   In the iPhone simulator renders, the largest vertical difference between a
   trip card midpoint and its gauge dot was 0.5 pt across the four widths in
   light and dark. These are static layout checks. Verify live rotation, VoiceOver,
   Reduce Motion, drag and picker parity, and touch targets on a device.

## Verification and rollout

- The [phase 5 commands](../plans/2026-12-30-smart-shift-event-timeline.md#slice-5--release)
  passed web lint, type checking, production build, iOS lint and optimized simulator build.
  The web suite passed 5,677 tests with 1,012 skipped. The separate disposable PostgreSQL
  run passed 408 with one skipped, including shared membership. Core passed 1,009.
  The full iPhone simulator run passed 1,986. The iPad run passed all nine release tests.
- Model tests exercise missing route responses (404 and 405), transient failure (503),
  expiry, stale data and late requests. The loading cards wait 250 ms.
  The battery chart waits for a fallback decision. Confirm a cold start on a
  phone, then repeat with a pre-timeline binary and an actual older server before rollout.
- The first 36 successful local baselines measured 29 ms median and 97 ms p95
  in the route. Two previews took 61 and 136 ms. No rejected, failed or unavailable
  outcomes were logged in that sample. This is too little traffic for alert thresholds.
  Validate a controlled Preview failure and measure fallback and stale rates before
  enabling alerts or expanding access. Keep #806 open through these checks.
