-- Migration: calendar_return_owners
-- Created at: 2026-12-21T04:12:30.419Z

-- The car timestamp now wakes retention only. It cannot identify the driver.
CREATE TABLE IF NOT EXISTS "SiteCalendarReturn" (
    site_id text NOT NULL,
    vehicle_job_id text NOT NULL,
    subscription_id text NOT NULL REFERENCES "SiteCalendarSubscription"(id) ON DELETE CASCADE,
    available_at timestamptz NOT NULL,
    PRIMARY KEY (site_id, vehicle_job_id, subscription_id),
    FOREIGN KEY (site_id, vehicle_job_id) REFERENCES "SiteLoadProfile"(site_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS calendar_return_feed ON "SiteCalendarReturn"(subscription_id);
CREATE INDEX IF NOT EXISTS calendar_return_due ON "SiteCalendarReturn"(available_at);
ALTER TABLE "SiteCalendarReturn" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SiteCalendarReturn" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SiteCalendarReturn" TO service_role;
