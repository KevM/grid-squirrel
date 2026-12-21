-- Migration: pause_reconnection_during_archive_erasure
-- Created at: 2026-12-21T02:00:06.120Z
BEGIN;
CREATE INDEX IF NOT EXISTS archive_erasure_home ON "ArchiveErasure" (site_id) WHERE verified_at IS NULL;

-- AFTER waits for a conflicting Site deletion to commit before checking its manifest.
CREATE OR REPLACE FUNCTION guard_archive_reconnection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "ArchiveErasure" WHERE site_id = NEW.id AND verified_at IS NULL) THEN
        RAISE EXCEPTION 'Home archive erasure pending' USING ERRCODE = 'GS001';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_archive_reconnection ON "Site";
CREATE TRIGGER guard_archive_reconnection AFTER INSERT OR UPDATE OF id ON "Site"
    FOR EACH ROW EXECUTE FUNCTION guard_archive_reconnection();

-- The manifest's prefix scan owns late uploads, including after automatic retries stop.
-- Suppressing INSERT also prevents RETURNING delete_now from authorizing a direct delete.
CREATE OR REPLACE FUNCTION guard_archive_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "ArchiveErasure" e WHERE e.verified_at IS NULL AND
        ((e.bucket = NEW.bucket AND starts_with(NEW.object_key, e.key_prefix || 'v1/' || e.site_id || '/'))
          OR e.objects @> jsonb_build_array(jsonb_build_object('bucket', NEW.bucket, 'key', NEW.object_key)))) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_archive_tombstone ON "ArchiveObjectTombstone";
CREATE TRIGGER guard_archive_tombstone BEFORE INSERT ON "ArchiveObjectTombstone"
    FOR EACH ROW EXECUTE FUNCTION guard_archive_tombstone();
COMMIT;
