ALTER TABLE "User" ADD COLUMN IF NOT EXISTS display_name text;
ALTER TABLE "SiteIgnoredLocation" ADD COLUMN IF NOT EXISTS created_by_user_id text;
-- Attribute legacy places only where ownership is unambiguous.
UPDATE "SiteIgnoredLocation" i SET created_by_user_id = s.owner
FROM (SELECT site_id, min(created_by_user_id) AS owner FROM "SiteCalendarSubscription"
      GROUP BY site_id HAVING count(DISTINCT created_by_user_id) = 1 AND count(*) = count(created_by_user_id)) s
WHERE i.site_id = s.site_id AND i.created_by_user_id IS NULL;
-- Resolve ownership before deleting calendars so ambiguous places are never reassigned.
DELETE FROM "SiteIgnoredLocation" i WHERE NOT EXISTS (
    SELECT 1 FROM "SiteMember" m WHERE m.site_id = i.site_id AND m.user_id = i.created_by_user_id
);
DELETE FROM "SiteCalendarSubscription" s WHERE NOT EXISTS (
    SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.site_id AND m.user_id = s.created_by_user_id
);
ALTER TABLE "SiteCalendarSubscription" ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE "SiteIgnoredLocation" ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE "SiteIgnoredLocation" DROP CONSTRAINT IF EXISTS "SiteIgnoredLocation_site_id_normalized_location_hash_key";
CREATE UNIQUE INDEX IF NOT EXISTS ignored_place_owner ON "SiteIgnoredLocation"(site_id, created_by_user_id, normalized_location_hash);

-- Membership deletion, including reconciliation and account removal, is the revocation boundary.
-- NOT VALID avoids rewriting historical installations during rollout.
ALTER TABLE "SiteCalendarSubscription" DROP CONSTRAINT IF EXISTS calendar_member,
    ADD CONSTRAINT calendar_member FOREIGN KEY (site_id, created_by_user_id)
    REFERENCES "SiteMember"(site_id, user_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
-- Resolve ownership before deleting calendars so ambiguous places are never reassigned.
DELETE FROM "SiteIgnoredLocation" i WHERE NOT EXISTS (
    SELECT 1 FROM "SiteMember" m WHERE m.site_id = i.site_id AND m.user_id = i.created_by_user_id
);
DELETE FROM "SiteCalendarSubscription" s WHERE NOT EXISTS (
    SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.site_id AND m.user_id = s.created_by_user_id
);
ALTER TABLE "SiteCalendarSubscription" ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE "SiteIgnoredLocation" ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE "SiteIgnoredLocation" DROP CONSTRAINT IF EXISTS ignored_member,
    ADD CONSTRAINT ignored_member FOREIGN KEY (site_id, created_by_user_id)
    REFERENCES "SiteMember"(site_id, user_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "TrmnlInstallation" DROP CONSTRAINT IF EXISTS installation_member,
    ADD CONSTRAINT installation_member FOREIGN KEY (site_id, installed_by_user_id)
    REFERENCES "SiteMember"(site_id, user_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED NOT VALID;

CREATE OR REPLACE FUNCTION public.remove_departing_member_grants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    DELETE FROM public."OAuthAuthCode"
    WHERE user_id = OLD.user_id AND OLD.site_id = ANY(site_ids) AND consumed_at IS NULL;
    DELETE FROM public."OAuthGrantSite" gs USING public."OAuthGrant" g
    WHERE gs.grant_id = g.id AND g.user_id = OLD.user_id AND gs.site_id = OLD.site_id;
    RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS revoke_member_grants ON "SiteMember";
CREATE TRIGGER revoke_member_grants AFTER DELETE ON "SiteMember"
FOR EACH ROW EXECUTE FUNCTION public.remove_departing_member_grants();

-- An authorization already in flight cannot attach a grant after departure.
CREATE OR REPLACE FUNCTION public.require_grant_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    PERFORM 1 FROM public."SiteMember" m
    JOIN public."OAuthGrant" g ON g.user_id = m.user_id
    WHERE g.id = NEW.grant_id AND m.site_id = NEW.site_id FOR KEY SHARE OF m;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Home membership required' USING ERRCODE = '23503', CONSTRAINT = 'oauth_grant_membership';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS check_grant_membership ON "OAuthGrantSite";
CREATE TRIGGER check_grant_membership BEFORE INSERT OR UPDATE ON "OAuthGrantSite"
FOR EACH ROW EXECUTE FUNCTION public.require_grant_membership();
