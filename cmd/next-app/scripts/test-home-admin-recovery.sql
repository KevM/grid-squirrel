-- Disposable full-schema fixture. All changes, including successful recovery, roll back.
\set ON_ERROR_STOP on
BEGIN;
\ir assert-migration-copy.sql
DO $$
BEGIN
    IF current_database()<>'readiness' OR inet_server_addr() IS NOT NULL THEN
        RAISE EXCEPTION 'Unexpected recovery fixture';
    END IF;
END $$;
COMMIT;
\ir ../db-migrations/20261227173314_home_admin_recovery.sql
BEGIN;
UPDATE "User" SET auth_status='active', tesla_refresh_state='ready', refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp()+interval '1 second';
CREATE TEMP VIEW fixture AS SELECT * FROM home_admin_review WHERE site_id='retired-site';
DO $$
DECLARE
    target uuid;
    approval text;
    ticket uuid := gen_random_uuid();
BEGIN
    IF has_function_privilege('authenticated','recover_home_admin(uuid,text,text,uuid)','execute')
       OR has_function_privilege('service_role','recover_home_admin(uuid,text,text,uuid)','execute')
       OR has_table_privilege('anon','home_admin_review','select') THEN
        RAISE EXCEPTION 'Recovery exposed';
    END IF;
    SELECT home_id,fingerprint INTO STRICT target,approval FROM fixture
        WHERE disposition='review_single' AND account_id='retired-member' AND fingerprint IS NOT NULL;
    BEGIN
        PERFORM recover_home_admin(target,'retired-member',approval,NULL);
        RAISE EXCEPTION 'Missing case accepted';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    INSERT INTO "Site" (id,user_id,name,installed,timezone,json)
        VALUES ('other','retired-member','Other','2024-01-01','UTC','{}');
    INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
        VALUES ('other','retired-member','other',clock_timestamp());
    BEGIN
        PERFORM recover_home_admin((SELECT home_id FROM home_admin_review WHERE site_id='other'),
            'retired-member',approval,ticket);
        RAISE EXCEPTION 'Cross-Home approval accepted';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id)
        VALUES ('retired-site','retired-admin','alias');
    BEGIN
        PERFORM recover_home_admin(target,'retired-member',approval,ticket);
        RAISE EXCEPTION 'Accepted stale single member review';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    SELECT fingerprint INTO STRICT approval FROM fixture
        WHERE disposition='review_shared' AND account_id='retired-member';
    BEGIN
        PERFORM recover_home_admin(target,'retired-admin',approval,ticket);
        RAISE EXCEPTION 'Approval applied to a different account';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    UPDATE "HomeMembership" SET suspended_at=now() WHERE home_id=target AND account_id='retired-member';
    IF EXISTS (SELECT FROM fixture WHERE fingerprint IS NOT NULL) THEN RAISE EXCEPTION 'Suspension ignored'; END IF;
    UPDATE "HomeMembership" SET suspended_at=NULL;
    BEGIN
        INSERT INTO "HomeMembershipRemoval"(home_id,account_id) VALUES (target,'retired-member');
        IF EXISTS (SELECT FROM fixture WHERE fingerprint IS NOT NULL) THEN RAISE EXCEPTION 'Removal ignored'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
    EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
    END;
    UPDATE "HomeMembership" SET role='admin',basis='explicit',verified_until=NULL,suspended_at=now()
        WHERE account_id='retired-admin';
    IF EXISTS (SELECT FROM fixture WHERE fingerprint IS NOT NULL) THEN RAISE EXCEPTION 'Dormant Admin replaced'; END IF;
    UPDATE "HomeMembership" SET role='member',basis='tesla',verified_until=now()+interval '48 hours',suspended_at=NULL
        WHERE account_id='retired-admin';
    INSERT INTO "ArchiveErasure"(site_id,key_prefix,objects) VALUES ('alias','','[]');
    IF EXISTS (SELECT FROM fixture WHERE fingerprint IS NOT NULL) THEN RAISE EXCEPTION 'Erasure ignored'; END IF;
    DELETE FROM "ArchiveErasure";
    UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days' WHERE user_id='retired-member';
    BEGIN
        PERFORM recover_home_admin(target,'retired-member',approval,ticket);
        RAISE EXCEPTION 'Expired proof accepted';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp() WHERE user_id='retired-member';
    SELECT fingerprint INTO STRICT approval FROM fixture WHERE account_id='retired-member';
    PERFORM recover_home_admin(target,'retired-member',approval,ticket);
    IF NOT EXISTS (SELECT FROM "HomeMembership" WHERE home_id=target AND account_id='retired-member'
            AND role='admin' AND basis='explicit' AND verified_until IS NULL AND recovery_case_id=ticket)
       OR NOT EXISTS (SELECT FROM "HomeMembership" WHERE account_id='retired-admin' AND role='member' AND basis='tesla')
       OR EXISTS (SELECT FROM fixture WHERE disposition<>'admin' OR fingerprint IS NOT NULL)
       OR NOT EXISTS (SELECT FROM home_admin_review WHERE site_id='other' AND disposition='review_single')
       OR EXISTS (SELECT FROM "Site" WHERE created_by_user_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Incorrect recovery';
    END IF;
    BEGIN
        PERFORM recover_home_admin(target,'retired-member',approval,ticket);
        RAISE EXCEPTION 'Replayed recovery';
    EXCEPTION WHEN SQLSTATE 'GS015' THEN NULL;
    END;
    DELETE FROM "SiteMember" WHERE user_id='retired-member';
    IF NOT EXISTS (SELECT FROM fixture WHERE disposition='admin' AND account_id='retired-member') THEN
        RAISE EXCEPTION 'Explicit Admin lost on disconnect';
    END IF;
END $$;
ROLLBACK;
