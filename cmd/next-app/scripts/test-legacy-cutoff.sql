-- Disposable cutoff fixture only. One candidate has two systems.
\set ON_ERROR_STOP on
\ir assert-migration-copy.sql
SELECT fingerprint AS reviewed FROM legacy_cutoff_review \gset
DO $$
BEGIN
    IF current_database() <> 'cutoff' OR inet_server_addr() IS NOT NULL
       OR (SELECT array_agg(account_id) FROM legacy_cutoff_eligibility WHERE disposition='candidate')
          IS DISTINCT FROM ARRAY['retired-member']::text[] THEN
        RAISE EXCEPTION 'Expected local synthetic cutoff fixture';
    END IF;
    IF EXISTS (SELECT FROM "LegacyCutoff") OR
       EXISTS (SELECT FROM "LegacyCutoffAccount") OR
       EXISTS (SELECT FROM "LegacyCutoffSystem") THEN
        RAISE EXCEPTION 'Migration activated the cutoff';
    END IF;
    IF has_function_privilege('authenticated','freeze_legacy_cutoff(text)','execute')
       OR has_function_privilege('service_role','freeze_legacy_cutoff(text)','execute')
       OR has_table_privilege('anon','legacy_cutoff_review','select')
       OR has_table_privilege('authenticated','legacy_cutoff_eligibility','select') THEN
        RAISE EXCEPTION 'Unexpected cutoff permissions';
    END IF;
END $$;

-- An unchanged count cannot authorize a changed identity or credential generation.
BEGIN;
UPDATE "User" SET tesla_credential_generation=tesla_credential_generation+1 WHERE id='retired-member';
SELECT set_config('test.reviewed', :'reviewed', true) AS saved \gset
DO $$
BEGIN
    BEGIN
        PERFORM freeze_legacy_cutoff(current_setting('test.reviewed'));
        RAISE EXCEPTION 'Stale review accepted';
    EXCEPTION WHEN SQLSTATE 'GS010' THEN NULL;
    END;
    UPDATE "User" SET auth_status='active', tesla_refresh_state='ready' WHERE id='retired-member';
    BEGIN
        PERFORM freeze_legacy_cutoff(current_setting('test.reviewed'));
        RAISE EXCEPTION 'Reconnected account accepted';
    EXCEPTION WHEN SQLSTATE 'GS010' THEN NULL;
    END;
    IF EXISTS (SELECT FROM "LegacyCutoff") THEN RAISE EXCEPTION 'Partial cutoff'; END IF;
END $$;
ROLLBACK;

-- Never let departure cascades erase personal configuration implicitly.
BEGIN;
INSERT INTO "SiteIgnoredLocation"(site_id,created_by_user_id,normalized_location_hash,label)
    VALUES ('second','retired-member','synthetic','Fixture');
SELECT set_config('test.reviewed', :'reviewed', true) AS saved \gset
DO $$
BEGIN
    BEGIN
        PERFORM activate_legacy_setup(current_setting('test.reviewed'));
        RAISE EXCEPTION 'Dependent settings lost';
    EXCEPTION WHEN SQLSTATE 'GS013' THEN NULL;
    END;
    IF EXISTS (SELECT FROM "LegacyCutoff") OR NOT EXISTS (SELECT FROM "SiteIgnoredLocation") THEN
        RAISE EXCEPTION 'Partial retirement';
    END IF;
END $$;
ROLLBACK;

-- Verify replay before testing activation with displays.
\ir ../db-migrations/20261227141846_retire_legacy_trmnl.sql

-- An installation without a proven installer must never be retired automatically.
BEGIN;
INSERT INTO "TrmnlInstallation"(site_id) VALUES ('second');
INSERT INTO "TrmnlInstallation"(site_id,installed_by_user_id) VALUES ('retired-site','retired-member');
DO $$
DECLARE
    installer text;
    reviewed text;
BEGIN
    -- The installation FK is deferred and was added NOT VALID for legacy rows.
    FOREACH installer IN ARRAY ARRAY[NULL, 'retired-admin']::text[] LOOP
        UPDATE "TrmnlInstallation" SET installed_by_user_id=installer WHERE site_id='second';
        SELECT fingerprint INTO reviewed FROM legacy_cutoff_review;
        BEGIN
            PERFORM activate_legacy_setup(reviewed);
            RAISE EXCEPTION 'Unrelated or unattributed display accepted';
        EXCEPTION WHEN SQLSTATE 'GS013' THEN NULL;
        END;
        IF EXISTS (SELECT FROM "LegacyCutoff") OR (SELECT count(*) FROM "TrmnlInstallation") <> 2 THEN
            RAISE EXCEPTION 'Partial retirement';
        END IF;
    END LOOP;
END $$;
ROLLBACK;

-- Include paired and loose pending installs on both candidate systems, plus
-- a live installation outside the cutoff. Never infer ownership from a UUID.
BEGIN;
INSERT INTO "Site" (id,user_id,name,installed,timezone,json)
    VALUES ('kept','retired-admin','Kept','2024-01-01','UTC','{}');
INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id)
    VALUES ('kept','retired-admin','kept');
INSERT INTO "TrmnlInstallation"(site_id,installed_by_user_id,uuid,access_token) VALUES
    ('retired-site','retired-member','paired','fake-1'),
    ('second','retired-member',NULL,'fake-2'),
    ('second','retired-member','another','fake-3'),
    ('kept','retired-admin','unrelated','fake-4');
SELECT set_config('test.reviewed', fingerprint, true) FROM legacy_cutoff_review \gset
UPDATE "TrmnlInstallation" SET uuid='claimed' WHERE uuid IS NULL;
DO $$
BEGIN
    BEGIN
        PERFORM activate_legacy_setup(current_setting('test.reviewed'));
        RAISE EXCEPTION 'Stale display review accepted';
    EXCEPTION WHEN SQLSTATE 'GS010' THEN NULL;
    END;
    IF EXISTS (SELECT FROM "LegacyCutoff") OR (SELECT count(*) FROM "TrmnlInstallation") <> 4 THEN
        RAISE EXCEPTION 'Stale review changed installations';
    END IF;
END $$;
UPDATE "TrmnlInstallation" SET uuid=NULL WHERE uuid='claimed';
UPDATE "TrmnlInstallation" SET uuid='still-live' WHERE site_id='kept';
SELECT activate_legacy_setup(current_setting('test.reviewed'));
DO $$
BEGIN
    IF (SELECT count(*) FROM "TrmnlInstallation") <> 1 OR NOT EXISTS (
        SELECT FROM "TrmnlInstallation" WHERE site_id='kept' AND uuid='still-live' AND access_token='fake-4')
       OR (SELECT count(*) FROM "LegacyCutoffSystem") <> 2 THEN
        RAISE EXCEPTION 'Incorrect display retirement scope';
    END IF;
END $$;
ROLLBACK;

-- Exercise the separate, operator-only cutover and roll it back.
BEGIN;
SELECT activate_legacy_setup(:'reviewed');
DO $$
BEGIN
    IF (SELECT count(*) FROM home_admin_review WHERE disposition='retired' AND fingerprint IS NULL) <> 2
       OR EXISTS (SELECT FROM "SiteMember") OR EXISTS (SELECT FROM "HomeMembership")
       OR EXISTS (SELECT FROM "SystemConnection")
       OR (SELECT count(*) FROM "Site" WHERE legacy_retired_at IS NOT NULL
            AND user_id IS NULL AND tesla_connection_user_id IS NULL) <> 2
       OR has_function_privilege('service_role','activate_legacy_setup(text)','execute') THEN
        RAISE EXCEPTION 'Incorrect legacy retirement';
    END IF;
    BEGIN
        INSERT INTO "SiteMember"(site_id,user_id,tesla_energy_site_id)
            VALUES ('second','retired-member','second');
        RAISE EXCEPTION 'Retired system could be reclaimed';
    EXCEPTION WHEN SQLSTATE 'GS012' THEN NULL;
    END;
END $$;
ROLLBACK;

-- Only the disposable cutoff database keeps the snapshot for the replay.
SELECT freeze_legacy_cutoff(:'reviewed');
\ir ../db-migrations/20261226235509_legacy_onboarding_cutoff.sql
\ir ../db-migrations/20261227141846_retire_legacy_trmnl.sql
BEGIN;
DO $$
BEGIN
    IF (SELECT count(*) FROM "LegacyCutoff") <> 1 OR
       (SELECT count(*) FROM "LegacyCutoffAccount") <> 1 OR
       (SELECT count(*) FROM "LegacyCutoffSystem") <> 2 OR
       (SELECT count(*) FROM "SiteMember") <> 2 OR
       (SELECT count(*) FROM "HomeMembership") <> 2 THEN
        RAISE EXCEPTION 'Incorrect snapshot or mutated access';
    END IF;
    UPDATE "User" SET auth_status='active', tesla_refresh_state='ready' WHERE id='retired-member';
    BEGIN
        PERFORM freeze_legacy_cutoff(NULL);
        RAISE EXCEPTION 'Repeated freeze accepted';
    EXCEPTION WHEN SQLSTATE 'GS011' THEN NULL;
    END;
    IF NOT EXISTS (SELECT FROM "LegacyCutoffAccount" WHERE account_id='retired-member') THEN
        RAISE EXCEPTION 'Reconnect changed the frozen cohort';
    END IF;
    DELETE FROM "LegacyCutoffAccount" WHERE account_id='retired-member';
    IF EXISTS (SELECT FROM "LegacyCutoffSystem") OR NOT EXISTS (SELECT FROM "LegacyCutoff") THEN
        RAISE EXCEPTION 'Account cleanup must preserve the global cutoff';
    END IF;
END $$;
ROLLBACK;
