\set ON_ERROR_STOP on
\ir assert-migration-copy.sql
DO $$
BEGIN
    IF current_database()<>'readiness' OR inet_server_addr() IS NOT NULL THEN
        RAISE EXCEPTION 'Unexpected request fixture';
    END IF;
END $$;
\ir ../db-migrations/20261227195306_home_admin_request.sql
BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
CREATE TEMP VIEW request AS SELECT * FROM home_admin_request_status WHERE account_id='retired-member';
DO $$
DECLARE
    r record;
    old_key text;
    previous uuid;
BEGIN
    IF EXISTS (SELECT FROM request) THEN RAISE EXCEPTION 'Email gate bypassed'; END IF;
    UPDATE "User" SET email='verified@example.invalid',email_verified_at=now() WHERE id='retired-member';
    SELECT * INTO STRICT r FROM request WHERE status='available';
    BEGIN
        PERFORM recover_home_admin(r.home_id,r.account_id,r.fingerprint,gen_random_uuid());
        RAISE EXCEPTION 'Missing acceptance allowed';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    IF has_function_privilege('service_role','decline_home_admin_request(uuid,text,uuid)','execute')
       OR has_function_privilege('authenticated','change_home_admin_request(text,text,integer,text,text)','execute')
       OR has_table_privilege('anon','home_admin_request_status','select') THEN
        RAISE EXCEPTION 'Request access exposed';
    END IF;
    old_key:=r.form_key;
    IF change_home_admin_request(r.site_id,r.account_id,r.session_version+1,old_key,'accept')
       OR change_home_admin_request(r.site_id,'retired-admin',r.session_version,old_key,'accept')
       OR NOT change_home_admin_request(r.site_id,r.account_id,r.session_version,old_key,'accept')
       OR change_home_admin_request(r.site_id,r.account_id,r.session_version,old_key,'accept')
       OR EXISTS (SELECT FROM "HomeMembership" WHERE role='admin') THEN
        RAISE EXCEPTION 'Invalid submission scope';
    END IF;
    SELECT * INTO STRICT r FROM request WHERE status='pending';
    previous:=r.request_id;
    old_key:=r.withdraw_key;
    IF NOT change_home_admin_request(r.site_id,r.account_id,r.session_version,r.withdraw_key,'withdraw') THEN
        RAISE EXCEPTION 'Cannot withdraw';
    END IF;
    BEGIN
        PERFORM recover_home_admin(r.home_id,r.account_id,r.fingerprint,previous);
        RAISE EXCEPTION 'Withdrawn acceptance allowed';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    SELECT * INTO STRICT r FROM request WHERE status='available';
    PERFORM change_home_admin_request(r.site_id,r.account_id,r.session_version,r.form_key,'accept');
    IF change_home_admin_request(r.site_id,r.account_id,r.session_version,old_key,'withdraw') THEN
        RAISE EXCEPTION 'Old withdrawal cancelled a new request';
    END IF;
    UPDATE "User" SET session_version=session_version+1 WHERE id=r.account_id;
    SELECT * INTO STRICT r FROM request WHERE status='stale';
    BEGIN
        PERFORM recover_home_admin(r.home_id,r.account_id,r.fingerprint,r.request_id);
        RAISE EXCEPTION 'Stale consent allowed';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    PERFORM change_home_admin_request(r.site_id,r.account_id,r.session_version,r.form_key,'accept');
    SELECT * INTO STRICT r FROM request WHERE status='pending';
    UPDATE "User" SET email='other@example.invalid',email_verified_at=now() WHERE id='retired-admin';
    INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
        VALUES ('retired-site','retired-admin','second',clock_timestamp());
    PERFORM change_home_admin_request(site_id,account_id,session_version,form_key,'accept')
        FROM home_admin_request_status WHERE site_id=r.site_id;
    SELECT * INTO STRICT r FROM request WHERE status='pending';
    -- A different member's suspension pauses approval, not withdrawal.
    UPDATE "HomeMembership" SET suspended_at=now() WHERE account_id='retired-admin';
    IF NOT EXISTS (SELECT FROM request WHERE status='held' AND fingerprint IS NULL) THEN
        RAISE EXCEPTION 'Hidden held request';
    END IF;
    IF change_home_admin_request(r.site_id,r.account_id,r.session_version,r.form_key,'accept') THEN
        RAISE EXCEPTION 'Accepted on hold';
    END IF;
    IF NOT change_home_admin_request(r.site_id,r.account_id,r.session_version,r.withdraw_key,'withdraw') THEN
        RAISE EXCEPTION 'Pre-hold withdrawal rejected';
    END IF;
    UPDATE "HomeMembership" SET suspended_at=NULL WHERE account_id='retired-admin';
    SELECT * INTO STRICT r FROM request WHERE status='available';
    PERFORM change_home_admin_request(r.site_id,r.account_id,r.session_version,r.form_key,'accept');
    SELECT * INTO STRICT r FROM request WHERE status='pending';
    BEGIN
        PERFORM recover_home_admin(r.home_id,r.account_id,r.fingerprint,r.request_id);
        RAISE EXCEPTION 'Competing claim ignored';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    PERFORM decline_home_admin_request(home_id,account_id,request_id)
        FROM home_admin_request_status WHERE account_id='retired-admin' AND status='pending';
    PERFORM recover_home_admin(r.home_id,r.account_id,r.fingerprint,r.request_id);
    IF NOT EXISTS (SELECT FROM home_admin_request_status WHERE account_id='retired-admin' AND status='declined')
       THEN RAISE EXCEPTION 'Missing decline'; END IF;
    IF NOT EXISTS (SELECT FROM request WHERE status='approved') THEN RAISE EXCEPTION 'Missing approval'; END IF;
END $$;
ROLLBACK;
