# PWUsageBatterySaver

This directory is a standalone SwiftPM target. Its path keeps the web build of the reserve rules stable.

Battery Saver's wire models and their rules: the hold and its monitoring, the response, commands and
their results, the owner's choice, and the reserve plan for a given charge. Missing response fields fail decoding.
[Core](../SharedModels/BatteryHoldValidation.swift) translates failed site, reserve and command
checks to `PWUsageAPIError.invalidResponse`. The portable state tracks freshness, departures,
command confirmations and recovery after interruptions.

Restore carries the ID confirmed by the user as `expectedHoldId` so a replacement hold stays active.

**App side**

- [Battery Saver presentation](../../PWUsagePresentation/BatteryHold/) maps request failures and owns
  status polling, sheet refresh, setup choices, reserve freshness and labels.
  Its `Activity/` folder contains the payload, gauge geometry and display rules shared with the widget.
- `PWUsage/State/BatteryHold/` connects the app to ActivityKit. The dashboard supplies
  the selected home, permissions and scene changes to the presentation model.
- `PWUsage/Views/BatteryHold/` renders the sheet. `Shared/BatteryHold/` connects ActivityKit,
  access storage and widget views.

Test reserve rules, wire validation and transitions under `Tests/PWUsageBatterySaverTests/`.
Test error mapping, activity payloads and geometry under `Tests/PWUsageCoreTests/Presentation/BatteryHold/`.
Keep coordinator integration, asset and layout checks in the app suite. Core decoder integration has its own
`Tests/PWUsageCoreTests/BatteryHold/` suite.

`BatteryHoldReservePlan` also compiles as [Embedded Swift for Web](../../../../../../next-app/README.md#shared-smart-shift-rules).
Invalid charge readings produce no plan. Only the server sends commands and manages restoration.
