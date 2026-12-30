-- NULL distinguishes calendars that have not been scanned yet from a scan with no matches.
ALTER TABLE "SiteCalendarSubscription"
    ADD COLUMN IF NOT EXISTS color text NOT NULL DEFAULT 'gray'
        CHECK (color IN ('gray', 'pink', 'brown', 'gold')),
    ADD COLUMN IF NOT EXISTS matched_tags text[];
