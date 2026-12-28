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

-- Replaying the migration must not expand eligibility.
\ir ../db-migrations/20261227210726_single_home_admin_claim.sql
-- Simulate an eligible legacy membership (the original fixture was expired
-- during migration). An operator decision alone never changes the role.
BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
UPDATE "User" SET email='verified@example.invalid',email_verified_at=now() WHERE id='retired-member';
DO $$
DECLARE
    r record;
    k text;
    ticket uuid := gen_random_uuid();
BEGIN
    SELECT * INTO STRICT r FROM home_admin_request_status WHERE account_id='retired-member';
    IF has_function_privilege('service_role','claim_home_admin(text,text,integer,text)','execute')
        OR has_table_privilege('authenticated','home_admin_offer','select')
        OR claim_home_admin(r.site_id,r.account_id,r.session_version,r.form_key) THEN
        RAISE EXCEPTION 'Unapproved claim';
    END IF;
    UPDATE "HomeMembership" SET legacy_claim_candidate=true,admin_offer_id=ticket,
        admin_offer_key=r.form_key,admin_offer_until=now()+interval '1 day' WHERE account_id=r.account_id;
    SELECT claim_key INTO STRICT k FROM home_admin_offer;
    UPDATE "HomeMembership" SET legacy_claim_candidate=false WHERE account_id=r.account_id;
    IF claim_home_admin(r.site_id,r.account_id,r.session_version,k) THEN RAISE EXCEPTION 'Outside cohort'; END IF;
    UPDATE "HomeMembership" SET legacy_claim_candidate=true WHERE account_id=r.account_id;
    BEGIN
        UPDATE "User" SET email_verified_at=NULL WHERE id=r.account_id;
        IF claim_home_admin(r.site_id,r.account_id,r.session_version,k) THEN RAISE EXCEPTION 'Missing email'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    IF claim_home_admin(r.site_id,r.account_id,r.session_version,r.form_key)
        OR claim_home_admin(r.site_id,'retired-admin',r.session_version,k)
        OR claim_home_admin('other',r.account_id,r.session_version,k)
        OR claim_home_admin(r.site_id,r.account_id,r.session_version+1,k) THEN
        RAISE EXCEPTION 'Offer binding failed';
    END IF;
    UPDATE "HomeMembership" SET admin_offer_until=now() WHERE account_id=r.account_id;
    IF claim_home_admin(r.site_id,r.account_id,r.session_version,k) THEN RAISE EXCEPTION 'Expired offer'; END IF;
    UPDATE "HomeMembership" SET admin_offer_until=now()+interval '1 day' WHERE account_id=r.account_id;
    BEGIN
        INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
            VALUES ('retired-site','retired-admin','second',clock_timestamp());
        IF claim_home_admin(r.site_id,r.account_id,r.session_version,k) THEN RAISE EXCEPTION 'Shared claim'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    IF NOT claim_home_admin(r.site_id,r.account_id,r.session_version,k) THEN RAISE EXCEPTION 'Claim failed'; END IF;
    IF claim_home_admin(r.site_id,r.account_id,r.session_version,k)
       OR NOT EXISTS(SELECT FROM "HomeMembership" WHERE role='admin' AND basis='explicit'
          AND recovery_case_id=ticket AND admin_requested_at IS NOT NULL AND admin_offer_id IS NULL) THEN
        RAISE EXCEPTION 'Invalid claim outcome';
    END IF;
END $$;
ROLLBACK;

-- Reapply after the historical migrations exercised above.
\ir ../db-migrations/20261227220634_self_service_home_admin.sql
BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
DO $$
DECLARE
    r record;
    ordinary text;
BEGIN
    UPDATE "HomeMembership" SET legacy_claim_candidate=true WHERE account_id='retired-member';
    IF EXISTS (SELECT FROM self_service_home_admin) THEN RAISE EXCEPTION 'Missing email'; END IF;
    UPDATE "User" SET email='self@example.invalid',email_verified_at=now() WHERE id='retired-member';
    SELECT * INTO STRICT r FROM self_service_home_admin;
    SELECT form_key INTO STRICT ordinary FROM home_admin_request_status;
    IF has_function_privilege('service_role','accept_home_admin(text,text,integer,text)','execute')
       OR has_table_privilege('authenticated','self_service_home_admin','select')
       OR accept_home_admin(r.site_id,r.account_id,r.session_version,ordinary)
       OR accept_home_admin(r.site_id,r.account_id,r.session_version+1,r.claim_key)
       OR accept_home_admin(r.site_id,'retired-admin',r.session_version,r.claim_key)
       OR accept_home_admin('other',r.account_id,r.session_version,r.claim_key) THEN
        RAISE EXCEPTION 'Invalid self-service scope';
    END IF;
    BEGIN
        UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days';
        IF accept_home_admin(r.site_id,r.account_id,r.session_version,r.claim_key) THEN RAISE EXCEPTION 'Expired proof'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        UPDATE "User" SET tesla_refresh_state='uncertain' WHERE id=r.account_id;
        IF EXISTS (SELECT FROM self_service_home_admin) THEN RAISE EXCEPTION 'Uncertain connection'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
            VALUES ('retired-site','retired-admin','second',clock_timestamp());
        IF accept_home_admin(r.site_id,r.account_id,r.session_version,r.claim_key) THEN RAISE EXCEPTION 'Shared'; END IF;
        DELETE FROM "SiteMember" WHERE user_id='retired-admin';
        IF EXISTS (SELECT FROM self_service_home_admin) THEN RAISE EXCEPTION 'Formerly shared'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        INSERT INTO "HomeMembershipRemoval"(home_id,account_id) VALUES (r.home_id,'retired-admin');
        IF EXISTS (SELECT FROM self_service_home_admin) THEN RAISE EXCEPTION 'Removal'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    IF NOT accept_home_admin(r.site_id,r.account_id,r.session_version,r.claim_key) THEN RAISE EXCEPTION 'Self-service failed'; END IF;
    IF accept_home_admin(r.site_id,r.account_id,r.session_version,r.claim_key)
        OR NOT EXISTS(SELECT FROM "HomeMembership" WHERE role='admin' AND basis='explicit'
          AND recovery_case_id=admin_request_id AND admin_requested_at IS NOT NULL AND NOT legacy_claim_candidate)
        OR NOT EXISTS(SELECT FROM home_admin_request_status WHERE status='approved') THEN
        RAISE EXCEPTION 'Invalid self-service result';
    END IF;
END $$;
ROLLBACK;

-- Reapply scoped web query migration and verify parity, offer precedence and row-level locking.
\ir ../db-migrations/20261228094712_scope_home_admin_web_queries.sql
BEGIN;
-- Ineligible callers must not acquire HomeMembership write locks.
DO $$
BEGIN
    IF has_function_privilege('service_role','is_legacy_cutoff_candidate(text)','execute')
       OR has_function_privilege('service_role','home_admin_review_for_site(text)','execute')
       OR has_function_privilege('service_role','read_home_admin_request(text,text,integer,text)','execute')
       OR has_function_privilege('authenticated','read_home_admin_request(text,text,integer,text)','execute')
       OR has_function_privilege('anon','home_admin_review_for_site(text)','execute')
       OR has_function_privilege('service_role','change_home_admin_request(text,text,integer,text,text)','execute')
       OR has_function_privilege('service_role','claim_home_admin(text,text,integer,text)','execute')
       OR has_function_privilege('service_role','accept_home_admin(text,text,integer,text)','execute') THEN
        RAISE EXCEPTION 'Scoped Home admin functions exposed';
    END IF;
    IF accept_home_admin('retired-site','retired-member',0,'00')
       OR claim_home_admin('retired-site','retired-member',0,'00') THEN
        RAISE EXCEPTION 'Ineligible claim succeeded';
    END IF;
    IF EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='relation'
               AND relation='public."HomeMembership"'::regclass
               AND mode IN ('RowExclusiveLock','ShareLock','ShareRowExclusiveLock','ExclusiveLock')) THEN
        RAISE EXCEPTION 'Ineligible claim acquired HomeMembership write lock';
    END IF;
END $$;
ROLLBACK;

BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
UPDATE "User" SET email='scoped@example.invalid',email_verified_at=now() WHERE id='retired-member';
UPDATE "HomeMembership" SET legacy_claim_candidate=true WHERE account_id='retired-member';
DO $$
DECLARE
    rev record;
    g record;
    s record;
    req record;
    ss record;
    offer_key text;
    ticket uuid := gen_random_uuid();
BEGIN
    -- Exact parity between home_admin_review and home_admin_review_for_site.
    SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
    SELECT * INTO STRICT s FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
    IF (rev.home_id,rev.site_id,rev.account_id,rev.disposition,rev.fingerprint)
       IS DISTINCT FROM (s.home_id,s.site_id,s.account_id,s.disposition,s.fingerprint) THEN
        RAISE EXCEPTION 'Scoped review mismatch';
    END IF;

    -- Self-service mode matches self_service_home_admin when no offer is staged.
    SELECT * INTO STRICT ss FROM self_service_home_admin WHERE site_id='retired-site' AND account_id='retired-member';
    SELECT * INTO STRICT req FROM read_home_admin_request('retired-site','retired-member',ss.session_version,'self-service');
    IF req.status<>'claimable' OR req.key<>ss.claim_key OR req.withdraw_key<>'' THEN
        RAISE EXCEPTION 'Scoped self-service mismatch';
    END IF;

    -- Off mode matches home_admin_request_status.
    SELECT * INTO STRICT g FROM home_admin_request_status WHERE site_id='retired-site' AND account_id='retired-member';
    SELECT * INTO STRICT req FROM read_home_admin_request('retired-site','retired-member',g.session_version,'off');
    IF (req.status,req.key,req.withdraw_key) IS DISTINCT FROM (g.status,g.form_key,g.withdraw_key) THEN
        RAISE EXCEPTION 'Scoped request status mismatch';
    END IF;

    -- Preapproved offer takes precedence over self-service in self-service mode and claims with row locks only.
    BEGIN
        UPDATE "HomeMembership" SET admin_offer_id=ticket,admin_offer_key=g.form_key,
            admin_offer_until=now()+interval '1 day' WHERE account_id='retired-member';
        SELECT claim_key INTO STRICT offer_key FROM home_admin_offer WHERE account_id='retired-member';
        SELECT * INTO STRICT req FROM read_home_admin_request('retired-site','retired-member',g.session_version,'self-service');
        IF req.status<>'claimable' OR req.key<>offer_key THEN
            RAISE EXCEPTION 'Staged offer lost precedence in self-service mode';
        END IF;
        IF accept_home_admin('retired-site','retired-member',g.session_version,offer_key) THEN
            RAISE EXCEPTION 'Self-service claimed a staged offer';
        END IF;
        IF NOT claim_home_admin('retired-site','retired-member',g.session_version,offer_key) THEN
            RAISE EXCEPTION 'Staged offer claim failed';
        END IF;
        IF EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='relation'
                   AND relation IN ('public."User"'::regclass,'public."Site"'::regclass,'public."HomeMembership"'::regclass)
                   AND mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')) THEN
            RAISE EXCEPTION 'claim_home_admin took table-wide blocking lock';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Cutoff candidate parity: revoked + reconnect_required + expired proof yields cutoff_candidate.
    BEGIN
        UPDATE "User" SET auth_status='revoked',tesla_refresh_state='reconnect_required',
            auth_lost_at=now()-interval '1 hour',auth_restored_at=NULL WHERE id='retired-member';
        UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days' WHERE user_id='retired-member';
        UPDATE "Site" SET tesla_hardware_id='hw-cutoff' WHERE id='retired-site';
        SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
        SELECT * INTO STRICT s FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
        IF rev.disposition<>s.disposition OR rev.fingerprint IS DISTINCT FROM s.fingerprint THEN
            RAISE EXCEPTION 'Cutoff parity mismatch (% vs %)', rev.disposition, s.disposition;
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Scoped change_home_admin_request accept + withdraw cycle.
    BEGIN
        IF NOT change_home_admin_request('retired-site','retired-member',g.session_version,g.form_key,'accept') THEN
            RAISE EXCEPTION 'Scoped accept failed';
        END IF;
        SELECT * INTO STRICT req FROM read_home_admin_request('retired-site','retired-member',g.session_version,'off');
        IF req.status<>'pending' THEN RAISE EXCEPTION 'Expected pending after scoped accept'; END IF;
        IF NOT change_home_admin_request('retired-site','retired-member',g.session_version,req.withdraw_key,'withdraw') THEN
            RAISE EXCEPTION 'Scoped withdraw failed';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Self-service claim succeeds with row-level locks only and shows approved afterwards.
    IF NOT accept_home_admin('retired-site','retired-member',ss.session_version,ss.claim_key) THEN
        RAISE EXCEPTION 'Scoped self-service claim failed';
    END IF;
    IF EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='relation'
               AND relation IN ('public."User"'::regclass,'public."Site"'::regclass,'public."HomeMembership"'::regclass)
               AND mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')) THEN
        RAISE EXCEPTION 'accept_home_admin took table-wide blocking lock';
    END IF;
    SELECT * INTO STRICT req FROM read_home_admin_request('retired-site','retired-member',ss.session_version,'self-service');
    IF req.status<>'approved' THEN RAISE EXCEPTION 'Expected approved after self-service claim'; END IF;

    -- Ordinary (non-recovered) admin fast-path returns no rows.
    UPDATE "HomeMembership" SET recovery_case_id=NULL WHERE account_id='retired-member';
    IF EXISTS (SELECT FROM read_home_admin_request('retired-site','retired-member',ss.session_version,'self-service')) THEN
        RAISE EXCEPTION 'Ordinary admin should return no prompt';
    END IF;
END $$;
ROLLBACK;

-- Reapply hardened claim-lock migration and replay negative paths and disposition parity against final functions.
\ir ../db-migrations/20261228101700_harden_home_admin_claim_locks.sql
BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
UPDATE "User" SET email='final@example.invalid',email_verified_at=now() WHERE id='retired-member';
UPDATE "HomeMembership" SET legacy_claim_candidate=true WHERE account_id='retired-member';
DO $$
DECLARE
    ss record;
    req record;
    rev record;
    sc record;
    offer_key text;
    ticket uuid := gen_random_uuid();
BEGIN
    IF has_function_privilege('service_role','claim_home_admin(text,text,integer,text)','execute')
       OR has_function_privilege('service_role','accept_home_admin(text,text,integer,text)','execute')
       OR has_function_privilege('authenticated','claim_home_admin(text,text,integer,text)','execute')
       OR has_function_privilege('anon','accept_home_admin(text,text,integer,text)','execute') THEN
        RAISE EXCEPTION 'Hardened claim functions exposed';
    END IF;

    SELECT * INTO STRICT ss FROM self_service_home_admin WHERE site_id='retired-site' AND account_id='retired-member';
    SELECT * INTO STRICT req FROM home_admin_request_status WHERE site_id='retired-site' AND account_id='retired-member';

    -- Replay negative paths against final accept_home_admin and claim_home_admin.
    IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version+1,ss.claim_key)
       OR accept_home_admin(ss.site_id,'retired-admin',ss.session_version,ss.claim_key)
       OR accept_home_admin('other',ss.account_id,ss.session_version,ss.claim_key)
       OR accept_home_admin(ss.site_id,ss.account_id,ss.session_version,req.form_key) THEN
        RAISE EXCEPTION 'Final accept_home_admin scope failed';
    END IF;

    -- Expired proof rejected.
    BEGIN
        UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days' WHERE user_id='retired-member';
        IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
            RAISE EXCEPTION 'Final accept_home_admin allowed expired proof';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Shared Home parity (review_shared) and claim rejection.
    BEGIN
        INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
            VALUES ('retired-site','retired-admin','second',clock_timestamp());
        SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
        SELECT * INTO STRICT sc FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
        IF rev.disposition<>'review_shared' OR sc.disposition<>rev.disposition
           OR sc.fingerprint IS DISTINCT FROM rev.fingerprint THEN
            RAISE EXCEPTION 'Shared Home parity mismatch';
        END IF;
        IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
            RAISE EXCEPTION 'Final accept_home_admin allowed shared Home';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- SiteMember suspension parity (hold_decision) and claim rejection.
    BEGIN
        UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='retired-member';
        SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
        SELECT * INTO STRICT sc FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
        IF rev.disposition<>'hold_decision' OR sc.disposition<>rev.disposition OR sc.fingerprint IS NOT NULL THEN
            RAISE EXCEPTION 'Suspension parity mismatch';
        END IF;
        IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
            RAISE EXCEPTION 'Final accept_home_admin allowed suspended mapping';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- ArchiveErasure hold parity (hold_erasure) and claim rejection for both accept and claim paths.
    BEGIN
        INSERT INTO "ArchiveErasure"(site_id,key_prefix,objects) VALUES ('retired-site','','[]');
        SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
        SELECT * INTO STRICT sc FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
        IF rev.disposition<>'hold_erasure' OR sc.disposition<>rev.disposition OR sc.fingerprint IS NOT NULL THEN
            RAISE EXCEPTION 'Erasure hold parity mismatch';
        END IF;
        IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
            RAISE EXCEPTION 'Final accept_home_admin allowed during erasure hold';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Replay full negative and positive offer paths against final claim_home_admin.
    BEGIN
        UPDATE "HomeMembership" SET admin_offer_id=ticket,admin_offer_key=req.form_key,
            admin_offer_until=now()+interval '1 day' WHERE account_id='retired-member';
        SELECT claim_key INTO STRICT offer_key FROM home_admin_offer WHERE account_id='retired-member';
        IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,req.form_key)
           OR claim_home_admin(ss.site_id,'retired-admin',ss.session_version,offer_key)
           OR claim_home_admin('other',ss.account_id,ss.session_version,offer_key)
           OR claim_home_admin(ss.site_id,ss.account_id,ss.session_version+1,offer_key) THEN
            RAISE EXCEPTION 'Final claim_home_admin binding failed';
        END IF;
        BEGIN
            UPDATE "HomeMembership" SET admin_offer_until=now() WHERE account_id='retired-member';
            IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key) THEN
                RAISE EXCEPTION 'Final claim_home_admin allowed expired offer';
            END IF;
            RAISE SQLSTATE 'ZZ001';
        EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
        END;
        BEGIN
            UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='retired-member';
            IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key) THEN
                RAISE EXCEPTION 'Final claim_home_admin allowed suspended mapping';
            END IF;
            RAISE SQLSTATE 'ZZ001';
        EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
        END;
        BEGIN
            INSERT INTO "ArchiveErasure"(site_id,key_prefix,objects) VALUES ('retired-site','','[]');
            IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key) THEN
                RAISE EXCEPTION 'Final claim_home_admin allowed during erasure hold';
            END IF;
            RAISE SQLSTATE 'ZZ001';
        EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
        END;
        BEGIN
            INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
                VALUES ('retired-site','retired-admin','second',clock_timestamp());
            IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key) THEN
                RAISE EXCEPTION 'Final claim_home_admin allowed shared Home';
            END IF;
            RAISE SQLSTATE 'ZZ001';
        EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
        END;
        IF NOT claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key) THEN
            RAISE EXCEPTION 'Final claim_home_admin failed';
        END IF;
        IF claim_home_admin(ss.site_id,ss.account_id,ss.session_version,offer_key)
           OR NOT EXISTS (SELECT FROM "HomeMembership" WHERE account_id='retired-member'
              AND role='admin' AND basis='explicit' AND recovery_case_id=ticket
              AND admin_request_id=ticket AND admin_requested_at IS NOT NULL
              AND admin_offer_id IS NULL AND admin_offer_key IS NULL
              AND admin_offer_until IS NULL AND NOT legacy_claim_candidate) THEN
            RAISE EXCEPTION 'Final claim_home_admin produced invalid state';
        END IF;
        IF EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='relation'
                   AND relation IN ('public."User"'::regclass,'public."Site"'::regclass,
                                    'public."SiteMember"'::regclass,'public."HomeMembership"'::regclass)
                   AND mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')) THEN
            RAISE EXCEPTION 'Final claim_home_admin took table-wide blocking lock on operational table';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Removal decision parity (hold_decision) and claim rejection.
    BEGIN
        INSERT INTO "HomeMembershipRemoval"(home_id,account_id) VALUES (ss.home_id,'retired-admin');
        SELECT * INTO STRICT rev FROM home_admin_review WHERE site_id='retired-site' AND account_id='retired-member';
        SELECT * INTO STRICT sc FROM home_admin_review_for_site('retired-site') WHERE account_id='retired-member';
        IF rev.disposition<>'hold_decision' OR sc.disposition<>rev.disposition THEN
            RAISE EXCEPTION 'Removal parity mismatch';
        END IF;
        IF accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
            RAISE EXCEPTION 'Final accept_home_admin allowed after removal';
        END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;

    -- Operational tables must never take table-wide SHARE/EXCLUSIVE locks on claim.
    IF NOT accept_home_admin(ss.site_id,ss.account_id,ss.session_version,ss.claim_key) THEN
        RAISE EXCEPTION 'Final accept_home_admin failed';
    END IF;
    IF EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='relation'
               AND relation IN ('public."User"'::regclass,'public."Site"'::regclass,
                                'public."SiteMember"'::regclass,'public."HomeMembership"'::regclass)
               AND mode IN ('ShareLock','ShareRowExclusiveLock','ExclusiveLock','AccessExclusiveLock')) THEN
        RAISE EXCEPTION 'Hardened claim took table-wide blocking lock on operational table';
    END IF;
END $$;
ROLLBACK;

-- The one-time batch is independent of sign-in email and web consent.
BEGIN;
UPDATE "User" SET auth_status='active',tesla_refresh_state='ready',refresh_token='fixture',
    email=NULL,email_verified_at=NULL WHERE id='retired-member';
UPDATE "Site" SET json='{"battery_count":1}',tesla_hardware_id='fixture-powerwall' WHERE id='retired-site';
UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp();
DO $$
DECLARE
    reviewed text;
    target uuid;
BEGIN
    IF EXISTS (SELECT FROM legacy_admin_candidates) THEN RAISE EXCEPTION 'Expanded original cohort'; END IF;
    UPDATE "HomeMembership" SET legacy_claim_candidate=true WHERE account_id='retired-member';
    SELECT home_id INTO STRICT target FROM legacy_admin_candidates;
    SELECT fingerprint INTO STRICT reviewed FROM legacy_admin_batch;
    IF reviewed IS NULL OR has_function_privilege('service_role','assign_legacy_home_admins(text)','execute')
       OR has_function_privilege('authenticated','assign_legacy_home_admins(text)','execute')
       OR has_table_privilege('anon','legacy_admin_candidates','select') THEN RAISE EXCEPTION 'Batch exposed'; END IF;
    BEGIN
        UPDATE "Site" SET json='{}' WHERE id='retired-site';
        IF EXISTS (SELECT FROM legacy_admin_candidates) THEN RAISE EXCEPTION 'Missing battery'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days';
        IF EXISTS (SELECT FROM legacy_admin_candidates) THEN RAISE EXCEPTION 'Expired'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        UPDATE "HomeMembership" SET admin_request_id=gen_random_uuid() WHERE home_id=target;
        IF EXISTS (SELECT FROM legacy_admin_candidates) THEN RAISE EXCEPTION 'Prior decision'; END IF;
        RAISE SQLSTATE 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    END;
    BEGIN
        INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id,last_seen_in_tesla_at)
            VALUES ('retired-site','retired-admin','second',clock_timestamp());
        PERFORM assign_legacy_home_admins(reviewed);
        RAISE EXCEPTION 'Shared accepted';
    EXCEPTION WHEN SQLSTATE 'GS016' THEN NULL;
    END;
    BEGIN
        UPDATE "Site" SET tesla_hardware_id='changed' WHERE id='retired-site';
        PERFORM assign_legacy_home_admins(reviewed);
        RAISE EXCEPTION 'Stale batch accepted';
    EXCEPTION WHEN SQLSTATE 'GS016' THEN NULL;
    END;
    IF assign_legacy_home_admins(reviewed)<>1 THEN RAISE EXCEPTION 'Missing assignment'; END IF;
    IF NOT EXISTS (SELECT FROM "HomeMembership" WHERE home_id=target AND account_id='retired-member'
        AND role='admin' AND basis='explicit' AND legacy_admin_assigned_at IS NOT NULL
        AND recovery_case_id IS NULL AND admin_requested_at IS NULL AND admin_request_id IS NULL
        AND NOT legacy_claim_candidate AND verified_until IS NULL)
       OR NOT EXISTS(SELECT FROM legacy_admin_notice WHERE site_id='retired-site' AND account_id='retired-member')
       OR EXISTS(SELECT FROM legacy_admin_candidates) THEN RAISE EXCEPTION 'Wrong role or fabricated consent'; END IF;
    BEGIN
        PERFORM assign_legacy_home_admins(reviewed);
        RAISE EXCEPTION 'Replay accepted';
    EXCEPTION WHEN SQLSTATE 'GS016' THEN NULL;
    END;
END $$;
ROLLBACK;
