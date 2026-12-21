-- Migration: pause_archive_hardware_reconnection
-- Created at: 2026-12-21T02:12:29.177Z
BEGIN;
ALTER TABLE "ArchiveErasure" ADD COLUMN IF NOT EXISTS hardware_digest bytea
    CHECK (verified_at IS NULL OR hardware_digest IS NULL);
CREATE INDEX IF NOT EXISTS archive_erasure_hardware ON "ArchiveErasure" (hardware_digest)
    WHERE verified_at IS NULL AND hardware_digest IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_archive_reconnection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    hardware text := NULLIF(btrim(NEW.tesla_hardware_id), '');
BEGIN
    -- A re-invite can use a different Site primary key. Wait for deletion of
    -- the original hardware row before reading its newly committed manifest.
    IF hardware IS NOT NULL THEN
        PERFORM 1 FROM "Site" WHERE tesla_hardware_id = NEW.tesla_hardware_id AND id <> NEW.id
            ORDER BY id FOR KEY SHARE;
    END IF;
    IF EXISTS (SELECT FROM "ArchiveErasure" WHERE verified_at IS NULL AND
        (site_id = NEW.id OR hardware_digest = sha256(convert_to(hardware, 'UTF8')))) THEN
        RAISE EXCEPTION 'Home archive erasure pending' USING ERRCODE = 'GS001';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_archive_reconnection ON "Site";
CREATE TRIGGER guard_archive_reconnection AFTER INSERT OR UPDATE OF id, tesla_hardware_id ON "Site"
    FOR EACH ROW EXECUTE FUNCTION guard_archive_reconnection();
COMMIT;
