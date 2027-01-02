#!/usr/bin/env bash
# Rehearse the SQL chain on an empty, socket-only cluster. No remote targets.
set -euo pipefail
if [[ ${1:-} != --isolated ]]; then
  exec env -i PATH="$PATH" LC_ALL=C HOME=/var/empty /bin/bash --noprofile --norc "$0" --isolated "$@"
fi
cd "$(dirname "$0")/.."
work=$(mktemp -d /tmp/gs-migrations.XXXXXXXX)
export HOME="$work"
cleanup() {
  if [[ -f "$work/data/postmaster.pid" ]]; then
    pg_ctl -D "$work/data" -m immediate -w stop >/dev/null 2>&1 || exit 1
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
initdb -D "$work/data" -U postgres --no-locale -E UTF8 -A trust --no-sync >/dev/null
pg_ctl -D "$work/data" -o "-h '' -k $work -c unix_socket_permissions=0700" -l "$work/server.log" -w start >/dev/null
query() {
  psql -Xqw -h "$work" -U postgres -d postgres -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate "$@" > /dev/null 2>"$work/errors" || {
    echo "Migration rehearsal failed at $stage" >&2
    grep -Eo 'ERROR: +[0-9A-Z]{5}$' "$work/errors" >&2 || true
    exit 1
  }
}
stage=bootstrap
query <<'SQL'
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA extensions;
CREATE SCHEMA pwusage_env;
CREATE TABLE pwusage_env.environment(name text PRIMARY KEY);
INSERT INTO pwusage_env.environment VALUES ('dev');
CREATE TABLE pwusage_env.copy_scope(purpose text, created_at timestamptz);
INSERT INTO pwusage_env.copy_scope VALUES ('migration', now());
-- Record schedules without executing commands, reading Vault or enabling network extensions.
CREATE SCHEMA vault;
CREATE TABLE vault.secrets(id uuid, name text);
CREATE VIEW vault.decrypted_secrets AS SELECT id,name,NULL::text AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE FUNCTION vault.update_secret(uuid,text,text,text) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE SCHEMA cron;
CREATE TABLE cron.job(jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3)
  ON CONFLICT(jobname) DO UPDATE SET schedule=$2,command=$3 RETURNING jobid
$$;
CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$
  DELETE FROM cron.job WHERE jobname=$1 RETURNING true
$$;
SQL
query -f scripts/assert-migration-copy.sql
shopt -s nullglob
files=(db-migrations/*.sql supabase/migrations/*.sql)
(( ${#files[@]} > 0 ))
for file in "${files[@]}"; do
  [[ ${file##*/} =~ ^([0-9]{8})_?([0-9]{6})_[a-zA-Z0-9_-]+\.sql$ ]] || { echo "Invalid migration name" >&2; exit 1; }
  printf '%s\t%s\n' "${BASH_REMATCH[1]}${BASH_REMATCH[2]}" "$file"
done | sort > "$work/ordered"
# Reproduce #684 on main before the two earlier-dated #687 migrations.
if [[ ${2:-} == --production-order ]]; then
  awk '$1 == "20261220183006" || $1 == "20261220183007" { gap[++n]=$0; next }
       { print }
       $1 == "20261220185801" { for (i=1;i<=n;i++) print gap[i]; applied=n }
       END { if (applied != 2) exit 1 }' "$work/ordered" > "$work/upgrade"
  mv "$work/upgrade" "$work/ordered"
fi
previous=''
while read -r stage file; do
  [[ "$previous" != "$stage" ]] || { echo "Duplicate migration $stage"; exit 1; }
  previous=$stage
  if [[ ${2:-} == --maintenance && "$stage" > 20261220183005 && "$stage" != 20261220185801 ]]; then
    continue
  fi
  if [[ "${file##*/}" == 20260525030000_supabase_cron_trigger.sql ]]; then
    sed -e '/^CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;$/d' \
        -e '/^CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;$/d' "$file" > "$work/inert.sql"
    file="$work/inert.sql"
  fi
  if [[ "$stage" == 20261227210726 ]]; then
    # Rehearse the one-time selection on a current, email-less legacy account.
    query -c 'CREATE DATABASE claim_fixture TEMPLATE postgres'
    query -d claim_fixture <<'SQL'
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
SQL
    query -d claim_fixture -f "$file" </dev/null
    query -d claim_fixture <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM "HomeMembership" WHERE account_id='retired-member'
                   AND legacy_claim_candidate AND role='member' AND admin_offer_id IS NULL)
       OR EXISTS (SELECT FROM home_admin_offer) THEN RAISE EXCEPTION 'Unexpected legacy eligibility'; END IF;
END $$;
DELETE FROM "SiteMember" WHERE site_id='retired-site';
INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
VALUES ('retired-site','retired-member','retired-site',clock_timestamp());
SQL
    query -d claim_fixture -f "$file" </dev/null
    query -d claim_fixture -At -o "$work/cohort" -c 'SELECT legacy_claim_candidate FROM "HomeMembership"'
    grep -Fxq f "$work/cohort"
  fi
  if [[ "$stage" == 20261221180615 ]]; then
    query <<'SQL'
INSERT INTO "User" (id, roles, is_active) VALUES
  ('retired-member', '{}', true), ('retired-admin', '{admin}', true);
INSERT INTO "Site" (id, user_id, name, installed, timezone, json)
VALUES ('retired-site', 'retired-member', 'Fixture', '2024-01-01', 'UTC', '{}');
INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
VALUES ('retired-site', 'retired-member', 'retired-site');
INSERT INTO "SupportAccessGrant" (site_id, customer_id, admin_id, reason, started)
VALUES ('retired-site', 'retired-member', 'retired-admin', 'Fixture', true);
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM "SupportAccessGrant" WHERE site_id = 'retired-site') THEN
    RAISE EXCEPTION 'Grant fixture missing';
  END IF;
END $$;
INSERT INTO "SupportAccessAudit" (grant_id, admin_id, started_at, ended_at, deleted_at, notified)
VALUES ('retired', 'fixture', now(), now(), now(), NULL);
INSERT INTO "SupportAccessView" VALUES ('retired', now(), ARRAY['history_status']);
SQL
    query -f "$file" </dev/null
  fi
  query -f "$file" </dev/null
done < "$work/ordered"
if [[ ${2:-} == --maintenance ]]; then
  stage=maintenance
  node scripts/manage-dev-database.checks.mjs "$work"
  exit
fi
stage=retired-support
query <<'SQL'
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
             AND relname IN ('SupportAccessAudit','SupportAccessGrant','SupportAccessView','SupportAuditPurgeClock'))
     OR EXISTS (SELECT FROM cron.job WHERE jobname='support-audit-purge-trigger')
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ~ '(^|_)support_') THEN
    RAISE EXCEPTION 'Support objects survived removal';
  END IF;
END $$;
SQL
# Exercise real membership FKs and grant triggers, leaving the scrub fixture intact.
stage=home-departure
query <<'SQL'
BEGIN;
INSERT INTO "SiteCalendarSubscription" (id, site_id, created_by_user_id, label, encrypted_url, url_host)
VALUES ('cal', 'retired-site', 'retired-member', 'Fixture', 'fixture', 'example.test');
INSERT INTO "SiteIgnoredLocation" (site_id, created_by_user_id, normalized_location_hash, label)
VALUES ('retired-site', 'retired-member', 'fixture', 'Fixture');
INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES ('retired-site','retired-member');
WITH grant_row AS (
  INSERT INTO "OAuthGrant" (id, user_id, client_id, client_name, resource, scopes, max_expires_at, session_version)
  VALUES (gen_random_uuid(), 'retired-member', 'app', 'App', 'fixture', ARRAY['read'], now()+interval '1 day', 1)
  RETURNING id
) INSERT INTO "OAuthGrantSite" (grant_id, site_id) SELECT id, 'retired-site' FROM grant_row;
CREATE TEMP VIEW member_assets AS
  SELECT site_id FROM "SiteCalendarSubscription" UNION ALL SELECT site_id FROM "SiteIgnoredLocation"
  UNION ALL SELECT site_id FROM "TrmnlInstallation" UNION ALL SELECT site_id FROM "OAuthGrantSite";
UPDATE "SiteMember" SET access_suspended_at=now() WHERE site_id='retired-site';
DO $$
BEGIN
  IF (SELECT count(*) FROM member_assets WHERE site_id='retired-site') <> 4
     OR NOT EXISTS (SELECT FROM home_membership_comparison WHERE site_id='retired-site'
                    AND role='member' AND NOT legacy_access AND NOT candidate_access) THEN
    RAISE EXCEPTION 'Suspension must block access while preserving member assets';
  END IF;
  DELETE FROM "SiteMember" WHERE site_id='retired-site';
  IF EXISTS (SELECT FROM member_assets WHERE site_id='retired-site')
     OR EXISTS (SELECT FROM home_membership_comparison WHERE site_id='retired-site') THEN
    RAISE EXCEPTION 'Departure left assets or conditional membership behind';
  END IF;
END $$;
ROLLBACK;
SQL
# Exercise the report on a separate synthetic copy without disturbing the scrub fixture.
stage=home-readiness
query -c 'CREATE DATABASE readiness TEMPLATE postgres'
query -d readiness <<'SQL'
UPDATE "Site" SET tesla_connection_user_id='retired-member', billing_start_day=12 WHERE id='retired-site';
INSERT INTO "Tariff" (site_id,name) VALUES ('retired-site','fixture-rate');
INSERT INTO "TariffEffectivePeriod" (site_id, tariff_id, effective_from, source)
  SELECT site_id,id,'2026-01-01','tesla' FROM "Tariff" WHERE site_id='retired-site';
SQL
report() {
  PGOPTIONS="-c default_transaction_read_only=on" query -d readiness -At -o "$work/report" "$@" -f scripts/home-rollout-readiness.sql
}
report -v before_scrub=true
cat > "$work/expected" <<'ROWS'
1|0|0|0|0|0
1|1|0|0|0
1|0|0|1|0|1
1|0
actual|1|0|0
originals|0|0|0
reference|0|0|0
selections|0|0|0
sources|0|0|0
utilities|0|0|0
verification|0|0|0
versions|1|0|0
ROWS
cmp "$work/expected" "$work/report"
report -v before_scrub=true
cmp "$work/expected" "$work/report"
report
grep -Fxq '1|0|0|0|unknown|unknown' "$work/report"
grep -Fxq 'unknown|unknown|unknown|unknown|unknown|unknown' "$work/report"
stage=home-admin-recovery
query -d readiness -f scripts/test-home-admin-recovery.sql
stage=home-admin-request
query -d readiness -f scripts/test-home-admin-request.sql
stage=home-invitation
query -d readiness -f scripts/test-home-invitation.sql
stage=legacy-cutoff
query -c 'CREATE DATABASE cutoff TEMPLATE postgres'
query -d cutoff <<'SQL'
UPDATE "User" SET auth_status='revoked', tesla_refresh_state='reconnect_required';
UPDATE "Site" SET tesla_connection_user_id='retired-member';
UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days';
INSERT INTO "Site" (id,user_id,name,installed,timezone,json)
  VALUES ('second','retired-member','Second','2024-01-01','UTC','{}');
INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
  VALUES ('second','retired-member','second',now()-interval '3 days');
UPDATE "Site" SET tesla_connection_user_id='retired-member' WHERE id='second';
SQL
cutoff_check() {
  stage="legacy-cutoff-$1"
  PGOPTIONS="-c default_transaction_read_only=on" query -d cutoff -At -o "$work/cutoff" -f scripts/legacy-cutoff-inventory.sql
  printf '%s\n' "$1|1|2" 'exclude_no_links|1|0' | LC_ALL=C sort > "$work/expected-cutoff"
  cmp "$work/expected-cutoff" "$work/cutoff"
}
cutoff_check review_hardware
query -d cutoff <<'SQL'
UPDATE "Site" SET tesla_hardware_id='hw-' || id;
SQL
cutoff_check candidate
stage=admin-cutoff-inventory
PGOPTIONS="-c default_transaction_read_only=on" query -d cutoff -At -o "$work/admin" -f scripts/home-admin-inventory.sql
printf '%s\n' 'cutoff_candidate|2|0' > "$work/expected-admin"
cmp "$work/expected-admin" "$work/admin"
stage=legacy-freeze
query -d cutoff -f scripts/test-legacy-cutoff.sql
cutoff_check candidate
query -d cutoff <<'SQL'
UPDATE "User" SET tesla_disconnected_at=now() WHERE id='retired-member';
SQL
cutoff_check exclude_intentional_disconnect
query -d cutoff <<'SQL'
UPDATE "User" SET tesla_disconnected_at=NULL, auth_status='active', tesla_refresh_state='ready'
  WHERE id='retired-member';
SQL
cutoff_check exclude_no_confirmed_loss
query -d cutoff <<'SQL'
UPDATE "User" SET auth_status='revoked', tesla_refresh_state='reconnect_required' WHERE id='retired-member';
UPDATE "HomeMembership" SET suspended_at=now();
SQL
cutoff_check review_access_decision
query -d cutoff <<'SQL'
UPDATE "HomeMembership" SET suspended_at=NULL;
SQL
query -d cutoff <<'SQL'
UPDATE "SiteMember" SET last_seen_in_tesla_at=now() WHERE site_id='second';
SQL
cutoff_check exclude_current_proof
query -d cutoff <<'SQL'
UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days' WHERE site_id='second';
UPDATE "User" SET tesla_refresh_state='uncertain' WHERE id='retired-member';
SQL
cutoff_check exclude_no_confirmed_loss
query -d cutoff <<'SQL'
UPDATE "User" SET tesla_refresh_state='reconnect_required' WHERE id='retired-member';
INSERT INTO "BatteryHoldStartClaim" VALUES ('hw-second',gen_random_uuid(),now()+interval '1 hour');
SQL
cutoff_check review_battery
query -d cutoff <<'SQL'
DELETE FROM "BatteryHoldStartClaim";
INSERT INTO "BatteryHold" (site_id,original_reserve,target_reserve,parked_soc,baseline_load_w,safety_expires_at)
  VALUES ('second',20,100,80,500,now()+interval '1 hour');
SQL
cutoff_check review_battery
query -d cutoff <<'SQL'
DELETE FROM "BatteryHold";
INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('second','','[]');
SQL
cutoff_check review_erasure
query -d cutoff <<'SQL'
DELETE FROM "ArchiveErasure";
UPDATE "Site" SET tesla_hardware_id='shared-fixture';
SQL
cutoff_check review_shared
query -d cutoff <<'SQL'
UPDATE "Site" SET tesla_hardware_id=NULL;
UPDATE "HomeMembership" SET basis='explicit', verified_until=NULL WHERE home_id IN
  (SELECT u.home_id FROM "Site" s JOIN "UtilityService" u ON s.utility_service_id=u.id WHERE s.id='second');
SQL
cutoff_check exclude_explicit
query -d cutoff <<'SQL'
INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
  SELECT home_id,account_id FROM "HomeMembership" WHERE basis='explicit';
SQL
cutoff_check review_access_decision
query -d cutoff <<'SQL'
DELETE FROM "HomeMembershipRemoval";
SQL
cutoff_check review_links
stage=home-readiness-drift
query -d readiness <<'SQL'
UPDATE "HomeMembership" SET suspended_at=now();
INSERT INTO "HomeMembership" (home_id,account_id,role,basis,confirmed_by_account_id)
  SELECT id,'retired-admin','admin','explicit','retired-member' FROM "Home";
UPDATE "UtilityService" SET billing_start_day=19;
UPDATE "SystemConnection" SET commands_denied_at=now();
-- Simulate an inconsistent restore on the disposable clone only.
SET session_replication_role=replica;
UPDATE "TariffEffectivePeriod" SET utility_service_id=gen_random_uuid();
SQL
report -v before_scrub=true
grep -Fxq '1|1|0|0|1' "$work/report"
grep -Fxq '2|1|1|1|1|0' "$work/report"
grep -Fxq '1|1' "$work/report"
grep -Fxq 'actual|1|1|1' "$work/report"
stage=home-readiness-expired
query -d readiness -c "UPDATE pwusage_env.copy_scope SET created_at=now()-interval '8 days'"
if psql -Xqw -h "$work" -U postgres -d readiness -f scripts/home-rollout-readiness.sql >"$work/report" 2>"$work/errors"; then
  echo 'Readiness report accepted expired scratch' >&2
  exit 1
fi
grep -q 'expired isolated migration scope' "$work/errors"
test ! -s "$work/report"

# The scrub must fail closed if a restore skipped the membership trigger.
stage=stale-mirror
if psql -Xqw -h "$work" -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction \
    -c 'ALTER TABLE public."SiteMember" DISABLE TRIGGER mirror_tesla_system_connection' \
    -f scripts/sanitize-dev-copy.sql > /dev/null 2>"$work/errors"; then
  echo 'Scrub accepted an unsanitized SystemConnection' >&2
  exit 1
fi
grep -q 'System connection scrub mismatch' "$work/errors"
stage=scrub
query --single-transaction -f scripts/sanitize-dev-copy.sql
stage=home-readiness-scrubbed
query -At -o "$work/report" -f scripts/home-rollout-readiness.sql
grep -Fxq 'unknown|unknown|unknown|unknown|unknown|unknown' "$work/report"
echo "Replayed ${#files[@]} migrations and verified isolated scrub"
