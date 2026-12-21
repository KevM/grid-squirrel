-- Migration: guard_archive_aliases_and_orphan_purge
-- Created at: 2026-12-21T02:17:55.643Z
BEGIN;
ALTER TABLE "ArchiveErasure" ADD COLUMN IF NOT EXISTS alias_digests bytea[]
    CHECK (verified_at IS NULL OR alias_digests IS NULL);

CREATE OR REPLACE FUNCTION guard_archive_alias_and_purge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    -- The purge owns this prefix through its last DELETE. If creation wins
    -- instead, the purge sees the committed Site and skips the whole prefix.
    IF NOT pg_try_advisory_xact_lock(hashtext('archive-orphan'), hashtext(NEW.id)) THEN
        RAISE EXCEPTION 'Home archive cleanup pending' USING ERRCODE = 'GS001';
    END IF;
    -- A re-invited member may have a different Tesla ID and no hardware data.
    -- Wait for any deletion holding the canonical home before checking evidence.
    PERFORM 1 FROM "SiteMember" m JOIN "Site" s ON s.id = m.site_id
        WHERE m.tesla_energy_site_id = NEW.id AND s.id <> NEW.id ORDER BY s.id FOR KEY SHARE OF s;
    IF EXISTS (SELECT FROM "ArchiveErasure" WHERE verified_at IS NULL
        AND sha256(convert_to(NEW.id, 'UTF8')) = ANY(alias_digests)) THEN
        RAISE EXCEPTION 'Home archive erasure pending' USING ERRCODE = 'GS001';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_archive_alias_and_purge ON "Site";
CREATE TRIGGER guard_archive_alias_and_purge AFTER INSERT OR UPDATE OF id ON "Site"
    FOR EACH ROW EXECUTE FUNCTION guard_archive_alias_and_purge();
COMMIT;
