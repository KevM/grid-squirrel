#!/usr/bin/env bash
set -euo pipefail
# Synthetic local database only. Never load .env or use DATABASE_URL.
hold_pg_bin="${BATTERY_HOLD_PG_BIN:-$(pg_config --bindir)}"
hold_tmp_root=/tmp
if [[ -d /private/tmp ]]; then hold_tmp_root=/private/tmp; fi
hold_socket="$(mktemp -d "$hold_tmp_root/battery-hold-pg-XXXXXXXX")"
chmod 700 "$hold_socket"
hold_started=false
cleanup() {
  if [[ "$hold_started" == true ]]; then "$hold_pg_bin/pg_ctl" -D "$hold_socket/data" -m fast -w stop >/dev/null; fi
  rm -rf "$hold_socket"
}
trap cleanup EXIT
"$hold_pg_bin/initdb" -D "$hold_socket/data" -A trust --no-locale -E UTF8 >"$hold_socket/init.log"
# The cluster is deleted on exit, so skip crash durability. Its disk flushes made tests time out on slow runners.
LC_ALL=C "$hold_pg_bin/pg_ctl" -D "$hold_socket/data" -l "$hold_socket/server.log" \
  -o "-k $hold_socket -p 55440 -h '' -c fsync=off -c synchronous_commit=off -c full_page_writes=off" -w start >/dev/null
hold_started=true
export BATTERY_HOLD_TEST_SOCKET="$hold_socket"
# The APNs timeout test checks the delivery budget against a hung endpoint.
# Keep unrelated migration and query load out of that timing window.
npm test -- --run src/features/battery-saver/server/battery-hold-activity-delivery-postgres.test.ts "$@"
# Run account deletion without concurrent migrations competing for its test budget.
npm test -- --run src/features/account-deletion/server/account-deletion-postgres.test.ts "$@"
npm test -- --run src/lib/emergency-rehearsal-postgres.test.ts src/features/battery-saver/server/battery-hold-postgres.test.ts src/features/battery-saver/server/battery-hold-activity-postgres.test.ts \
  scripts/credential-boundaries.test.ts src/features/battery-saver/server/battery-hold-cron-postgres.test.ts src/features/battery-saver/server/battery-hold-activity-test-db.test.ts \
  src/features/rate-plans/server/tariff-timeline-repo-postgres.test.ts src/features/rate-plans/server/tariff-selection-audit-postgres.test.ts \
  src/features/rate-plans/server/tesla-tariff-sync-repo-postgres.test.ts src/features/rate-plans/server/tesla-tariff-sync-postgres.test.ts \
  src/lib/history-onboarding-postgres.test.ts src/features/solar/server/solar-forecast-postgres.test.ts \
  src/features/load-planning/server/jobs-postgres.test.ts src/features/trmnl/server/trmnl-installation-postgres.test.ts src/lib/session-revocation-postgres.test.ts \
  src/lib/shared-home-postgres.test.ts src/features/ev-calendar/server/ev-calendar-postgres.test.ts "$@"
