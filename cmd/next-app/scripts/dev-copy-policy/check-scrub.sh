#!/bin/bash
# Standalone synthetic check. Never inherit a connection or use a default socket.
set -eu
if [ "${1:-}" != --clean ]; then
    exec env -i PATH="$PATH" HOME=/var/empty LC_ALL=C /bin/bash --noprofile --norc "$0" --clean
fi
root=$(mktemp -d /tmp/copy-policy.XXXXXXXX)
trap 'pg_ctl -D "$root/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$root"' EXIT
export HOME="$root"
initdb -D "$root/db" -A trust --no-locale >/dev/null
pg_ctl -D "$root/db" -o "-k $root -c listen_addresses='' -c unix_socket_permissions=0700" -l "$root/startup" -w start >/dev/null
cd "$(dirname "$0")/.."
fixture() {
    psql -X -h "$root" -d postgres -q -v ON_ERROR_STOP=1 "$@" >/dev/null 2>&1
}
fixture <<'SQL'
CREATE SCHEMA pwusage_env;
CREATE TABLE pwusage_env.environment(name text);
INSERT INTO pwusage_env.environment VALUES ('dev');
CREATE TABLE "User"(id text PRIMARY KEY, email text UNIQUE, display_name text, tesla_email text,
 tesla_subject text, roles text[], auth_status text, access_token text, refresh_token text, is_active boolean);
INSERT INTO "User" SELECT i, i||'@fixture.invalid', 'fixture', 'fixture', i, ARRAY['admin'], 'active', NULL, NULL, true
 FROM generate_series(1,2) i;
CREATE TABLE "Site"(id text PRIMARY KEY, name text, json jsonb, tesla_connection_user_id text);
INSERT INTO "Site" VALUES ('s','fixture','{}','1');
CREATE TABLE "SiteMember"(site_id text, user_id text, tesla_energy_site_id text UNIQUE, commands_denied_at timestamptz);
INSERT INTO "SiteMember" VALUES ('s','1','100',NULL),('s','2','101',NULL);
CREATE TABLE "SiteUtility"(site_id text PRIMARY KEY, choice text, status text, next_check_at timestamptz);
INSERT INTO "SiteUtility" VALUES ('s','auto','running',NULL);
CREATE TABLE "SiteDayYearFile" AS SELECT 1;
CREATE TABLE "SiteIgnoredLocation" AS SELECT 1;
CREATE TABLE "SiteProcessedCalendarTrip" AS SELECT 1;
CREATE TABLE "EnergyDayArchive" AS SELECT 's' AS site_id, 42 AS load_power;
SQL
# One shared Home, one missing selection and one pointing to a nonmember.
fixture <<'SQL'
ALTER TABLE "Site" ADD COLUMN created_by_user_id text;
ALTER TABLE "SiteMember" ADD COLUMN access_suspended_at timestamptz;
UPDATE "Site" SET created_by_user_id='2';
UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='2';
INSERT INTO "Site" (id,created_by_user_id,tesla_connection_user_id)
 VALUES ('missing',NULL,NULL), ('mismatch','2','2');
INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id)
 VALUES ('missing','1','102'), ('mismatch','1','103');
SQL
refuse() {
    if fixture -f home-dev-ownership-inventory.sql; then echo 'Unsafe inventory scope accepted'; exit 1; fi
    if fixture -f sanitize-dev-copy.sql; then echo 'Unsafe scope accepted'; exit 1; fi
}
refuse
fixture <<'SQL'
CREATE TABLE pwusage_env.copy_scope(purpose text, created_at timestamptz);
INSERT INTO pwusage_env.copy_scope VALUES ('migration', now()-interval '168 hours');
SQL
refuse
fixture -c "UPDATE pwusage_env.copy_scope SET created_at=now(), purpose='beta'"
refuse
fixture -c "UPDATE pwusage_env.copy_scope SET purpose='migration'"
fixture -c "INSERT INTO pwusage_env.environment VALUES ('other')"
refuse
fixture -c "DELETE FROM pwusage_env.environment WHERE name='other'"
fixture -c "INSERT INTO pwusage_env.copy_scope VALUES ('migration', now())"
refuse
fixture -c "DELETE FROM pwusage_env.copy_scope WHERE created_at = (SELECT max(created_at) FROM pwusage_env.copy_scope)"
inventory() {
    psql -X -h "$root" -d postgres -qAt "$@" -f home-dev-ownership-inventory.sql
}
# homes, shared, unknown creator, departed creator, suspended mappings,
# missing selection, mismatched selection, accounts selected by multiple Homes.
test "$(inventory -v before_scrub=true)" = '3|1|1|1|1|1|1|0'
fixture -c "UPDATE \"Site\" SET tesla_connection_user_id='1' WHERE id='mismatch'"
test "$(inventory -v before_scrub=true)" = '3|1|1|1|1|1|0|1'
fixture -f sanitize-dev-copy.sql -f sanitize-dev-copy.sql
snapshot() {
    psql -X -h "$root" -d postgres -qAt -v ON_ERROR_STOP=1 \
        -c 'SELECT * FROM "Site" ORDER BY id' -c 'SELECT * FROM "SiteMember" ORDER BY site_id,user_id'
}
before=$(snapshot)
for run in 1 2; do
    test "$(inventory)" = '3|1|1|1|1|unknown|unknown|unknown'
done
test "$(snapshot)" = "$before"
fixture <<'SQL'
DO $$ BEGIN
 IF (SELECT count(DISTINCT email) FROM "User" WHERE email LIKE '%@example.invalid'
     AND display_name IS NULL AND tesla_email IS NULL AND tesla_subject IS NULL
     AND cardinality(roles)=0 AND NOT is_active AND auth_status='revoked') <> 2
 OR EXISTS (SELECT FROM "SiteDayYearFile")
 OR NOT EXISTS (SELECT FROM "SiteUtility" WHERE status='ready' AND next_check_at='infinity')
 OR EXISTS (SELECT FROM "SiteIgnoredLocation") OR EXISTS (SELECT FROM "SiteProcessedCalendarTrip")
 OR EXISTS (SELECT FROM "Site" WHERE name='fixture' OR json IS NOT NULL OR tesla_connection_user_id IS NOT NULL)
 OR (SELECT count(*) FROM "SiteMember" WHERE commands_denied_at IS NOT NULL AND tesla_energy_site_id LIKE 'copy-%') <> 4
 OR (SELECT count(*) FROM "EnergyDayArchive" WHERE site_id='s' AND load_power=42) <> 1
 THEN RAISE EXCEPTION 'scrub failed'; END IF;
END $$;
SQL
# Replay the existing pre-display-name fixture without loading app config.
fixture -c 'CREATE DATABASE earlier'
sed -n '/^const SCHEMA = `$/,/^`;/p' dev-copy-scripts.test.ts | sed '1d;$d' >"$root/earlier.sql"
fixture -d earlier -f "$root/earlier.sql"
fixture -d earlier <<'SQL'
CREATE SCHEMA pwusage_env;
CREATE TABLE pwusage_env.environment(name text);
INSERT INTO pwusage_env.environment VALUES ('dev');
CREATE TABLE pwusage_env.copy_scope(purpose text, created_at timestamptz);
INSERT INTO pwusage_env.copy_scope VALUES ('migration', now());
ALTER TABLE "User" DROP COLUMN tesla_refresh_state, DROP COLUMN is_refreshing,
 DROP COLUMN refresh_lock_expires, DROP COLUMN tesla_refresh_attempt_id;
SQL
fixture -d earlier -f sanitize-dev-copy.sql
fixture -d earlier <<'SQL'
DO $$ BEGIN
 IF EXISTS (SELECT FROM "TrmnlInstallation") OR EXISTS (SELECT FROM "SiteCalendarTripForecast")
 OR (SELECT count(*) FROM "User" WHERE email='copy-1@example.invalid' AND auth_status='revoked') <> 1
 THEN RAISE EXCEPTION 'legacy scrub failed'; END IF;
END $$;
SQL
echo 'Synthetic scrub checks passed'
