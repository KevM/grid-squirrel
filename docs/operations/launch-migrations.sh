#!/bin/sh
# Run from the repository root. No caller-supplied database or server configuration.
set -eu
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
work=$(mktemp -d /tmp/gs-launch.XXXXXXXX)
isolated() {
    env -i PATH="$PATH" HOME="$work" LC_ALL=C "$@"
}
cleanup() {
    if [ -f "$work/db/postmaster.pid" ]; then
        isolated pg_ctl -D "$work/db" -m immediate -w stop >/dev/null 2>&1 || exit 1
    fi
    rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
isolated initdb -D "$work/db" -U fixture -A trust --no-sync >/dev/null 2>&1 || exit 1
isolated pg_ctl -D "$work/db" -o "-h '' -k $work" -l "$work/server.log" -w start >/dev/null 2>&1 || exit 1
query() {
    isolated psql -X -qAt -v ON_ERROR_STOP=1 -h "$work" -U fixture -d postgres "$@" 2>/dev/null
}
query <<'SQL'
CREATE TABLE "User" (id text PRIMARY KEY, roles text[], is_active boolean);
CREATE TABLE "SiteMember" (site_id text, user_id text, PRIMARY KEY(site_id,user_id));
CREATE TABLE "OAuthGrantSite" (grant_id text, site_id text);
CREATE TABLE "SiteCalendarSubscription" (site_id text, created_by_user_id text);
CREATE TABLE "SiteIgnoredLocation" (site_id text, normalized_location_hash text);
CREATE TABLE "TrmnlInstallation" (site_id text, installed_by_user_id text);
CREATE TABLE "TrmnlManageHandoff" (id int);
INSERT INTO "TrmnlManageHandoff" VALUES (1);
CREATE TABLE "SupportAccessGrant" (customer_id text, admin_id text, started boolean, expires_at timestamptz, revoked_at timestamptz);
INSERT INTO "User" VALUES ('inactive-at-upgrade','{admin}',false), ('reactivated','{admin}',true),
    ('repromoted','{admin}',true), ('control','{admin}',true);
INSERT INTO "SupportAccessGrant"
SELECT 'customer', id, started, now() + interval '1 day', NULL FROM "User" CROSS JOIN (VALUES(true),(false)) AS states(started);
INSERT INTO "User" VALUES ('customer','{}',true), ('other-admin','{admin}',true),
    ('inactive-customer','{}',false), ('returning-customer','{}',true);
INSERT INTO "SupportAccessGrant"
SELECT id, 'other-admin', started, now() + interval '1 day', NULL FROM "User"
CROSS JOIN (VALUES(true),(false)) AS states(started)
WHERE id IN ('inactive-customer','returning-customer');
SQL
dir=cmd/next-app/db-migrations
case "${1:-fresh}" in
    fresh) baseline=$dir ;;
    --upgrade)
        # Exercise the exact SQL shipped in the original #687 branch, without
        # replaying corrected files whose versions would already be recorded.
        baseline=$work
        for file in 20261220183000_shared_home_privacy.sql 20261220183004_end_support_on_demotion.sql; do
            git show "e3acd95ed737a9a6c6fdf61c93dc34a44169a214:$dir/$file" > "$baseline/$file"
        done ;;
    *) exit 2 ;;
esac
query -f "$baseline/20261220183000_shared_home_privacy.sql" >/dev/null
query -f "$baseline/20261220183004_end_support_on_demotion.sql" >/dev/null
apply_migrations() {
    query -f "$dir/20261220185801_end_support_on_customer_deactivation.sql" >/dev/null
    query -f "$dir/20261221002731_reconcile_pilot_access.sql" >/dev/null
}
apply_migrations
query <<'SQL'
UPDATE "User" SET is_active=false WHERE id='reactivated';
UPDATE "User" SET is_active=true WHERE id='reactivated';
UPDATE "User" SET roles='{}' WHERE id='repromoted';
UPDATE "User" SET roles='{admin}' WHERE id='repromoted';
INSERT INTO "SupportAccessGrant" VALUES ('customer','inactive-at-upgrade',false,now()+interval '1 day',NULL);
UPDATE "User" SET is_active=false WHERE id='returning-customer';
INSERT INTO "SupportAccessGrant" VALUES ('returning-customer','other-admin',false,now()+interval '1 day',NULL);
UPDATE "User" SET is_active=true WHERE id='returning-customer';
SQL
result=0
check() {
    observed=$(query -c "$2")
    if [ "$observed" = "$3" ]; then echo "PASS $1"
    else echo "HOLD $1"; result=1; fi
}
check retired-handoffs 'SELECT count(*) FROM "TrmnlManageHandoff"' 0
check inactive-insert "SELECT count(*) FROM \"SupportAccessGrant\" WHERE customer_id='customer'" 8
check inactive-customer-insert "SELECT count(*) FROM \"SupportAccessGrant\" WHERE admin_id='other-admin'" 4
for customer in inactive-customer returning-customer; do
    check "$customer" "SELECT count(DISTINCT started) FROM \"SupportAccessGrant\" WHERE customer_id='$customer' AND revoked_at IS NOT NULL" 2
done
for role in inactive-at-upgrade reactivated repromoted control; do
    expected=2
    if [ "$role" = control ]; then expected=0; fi
    check "$role" "SELECT count(DISTINCT started) FROM \"SupportAccessGrant\" WHERE admin_id='$role' AND revoked_at IS NOT NULL" "$expected"
done
# Reapplying must succeed, but cannot repair a failed first pass for this gate.
if [ "$baseline" = "$dir" ]; then
    query -f "$dir/20261220183000_shared_home_privacy.sql" >/dev/null
    query -f "$dir/20261220183004_end_support_on_demotion.sql" >/dev/null
fi
apply_migrations
# Retire populated grants on both upgrade paths, including without pg_cron.
for pass in 1 2; do
    query -f "$dir/20261221180615_remove_support_access.sql" >/dev/null
done
check retired-grants "SELECT to_regclass('public.\"SupportAccessGrant\"') IS NULL" t
exit "$result"
