-- Migration: guard_learned_archive_aliases
-- Created at: 2026-12-21T02:25:50.650Z
BEGIN;
-- Rejoining an unfinished Site does not insert a Site row. Check both
-- identifiers on membership creation/remapping, and legacy upserts on refresh.
CREATE OR REPLACE FUNCTION guard_learned_archive_alias() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    home text;
    alias_id text;
    previous_hardware bytea;
BEGIN
    IF TG_TABLE_NAME = 'SiteMember' THEN
        home := NEW.site_id;
        alias_id := NEW.tesla_energy_site_id;
    ELSE
        home := NEW.id;
        alias_id := NEW.id;
        -- A refresh must not replace the only evidence linking this home to a pending erasure.
        previous_hardware := sha256(convert_to(btrim(OLD.tesla_hardware_id), 'UTF8'));
    END IF;
    IF EXISTS (SELECT FROM "ArchiveErasure" WHERE verified_at IS NULL AND
        (hardware_digest = previous_hardware OR site_id IN (home, alias_id)
         OR sha256(convert_to(home, 'UTF8')) = ANY(alias_digests)
         OR sha256(convert_to(alias_id, 'UTF8')) = ANY(alias_digests))) THEN
        RAISE EXCEPTION 'Home archive erasure pending' USING ERRCODE = 'GS001';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_learned_archive_alias ON "SiteMember";
CREATE TRIGGER guard_learned_archive_alias AFTER INSERT OR UPDATE OF site_id, tesla_energy_site_id ON "SiteMember"
    FOR EACH ROW EXECUTE FUNCTION guard_learned_archive_alias();
DROP TRIGGER IF EXISTS guard_learned_archive_alias ON "Site";
CREATE TRIGGER guard_learned_archive_alias AFTER UPDATE OF json ON "Site"
    FOR EACH ROW EXECUTE FUNCTION guard_learned_archive_alias();
COMMIT;
