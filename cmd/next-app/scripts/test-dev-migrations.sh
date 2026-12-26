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
echo "Replayed ${#files[@]} migrations and verified isolated scrub"
