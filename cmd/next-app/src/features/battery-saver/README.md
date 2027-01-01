# Battery Saver

- The Live page uses `components/BatteryHoldCard.tsx`. Settings uses `components/BatterySaverQuickLink.tsx`. Both share the [continue URL builder](../../lib/continue-logic.ts) with TRMNL.
- `domain/battery-hold-rules.ts` plans reserve levels. Detection evaluates samples and monitoring builds snapshots. These modules accept values and perform no I/O.
- Start and restore through `server/battery-hold-service.ts`. The monitor and cron services coordinate scheduled work. Keep reserve readback in `server/battery-reserve-verification.ts`.
- Account and membership transactions use `server/battery-saver-guard.ts` to lock sites before changing access. Keep locks and writes on the same client.
- The activity repository and delivery service own the Live Activity queue. The APNs adapter owns transport.

Run `npm run test:hold:postgres` from the web app for transaction, cron and delivery coverage.
