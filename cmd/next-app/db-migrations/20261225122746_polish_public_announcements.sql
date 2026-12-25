-- Correct published Markdown in place so the homepage, news and link previews agree.
-- Match only the old wording in the named posts. Keep links, authors and historical
-- feature names intact. This does not republish announcements to Discord.
DO $$
DECLARE
    correction record;
BEGIN
    FOR correction IN
        SELECT * FROM (VALUES
            ('Grid Squirrel is moving to gridsquirrel.app',
             '![Frankie-Announcer-800.webp](', '![Frankie the squirrel making an announcement]('),
            ('Load Timing Widget',
             '![trmnl-load-timing-widget.png](', '![Load Timing on a TRMNL display]('),
            ('Site Look Refresh',
             '![Screenshot 2026-02-25 at 1.34.45 PM.png](', '![Recent power flows shown as small charts in the header]('),
            ('Site Look Refresh', 'page header how has', 'page header now has'),
            ('Trmnl Chart Update',
             '![trmnl-chart-legend.png](', '![Energy chart and legend on a TRMNL display]('),
            ('February Trmnl Update',
             '![trmnl-view-update.png](', '![Updated TRMNL energy dashboard]('),
            ('January 2026 Refresh', '![usage-history.png](', '![Energy use over time in five-minute intervals]('),
            ('January 2026 Refresh', '**Site** Site navigation has been simplified.', '**Navigation:** We simplified the site menu.'),
            ('January 2026 Refresh', 'The site page charting is not more granular with 5 minute intervals.', 'Charts now show readings every five minutes.'),
            ('January 2026 Refresh', '[site news feed](/news) feed', '[site news feed](/news)'),
            ('Data Diet', 'hosting providers''s', 'hosting provider’s'),
            ('New Feature: Battery Hold - Helps Avoid Extra Battery Wear', 'is just want you need', 'is just what you need'),
            ('New Feature: Battery Hold - Helps Avoid Extra Battery Wear', 'surplus of overproduction', 'extra solar power')
        ) AS edits(post_title, original, replacement)
    LOOP
        UPDATE "SystemAnnouncement"
        SET content = replace(content, correction.original, correction.replacement), updated_at = now()
        WHERE title = correction.post_title AND strpos(content, correction.original) > 0;
    END LOOP;
END $$;

-- Keep the original screenshot URLs, replacing only the two verbose captions.
UPDATE "SystemAnnouncement"
SET content = regexp_replace(
    regexp_replace(content,
        $re$!\[Hold Battery card : A web interface component titled [^]]+\]\($re$,
        '![Keep the Powerwall at 43% while charging the car]('),
    $re$!\[Hold Battery Modal: "Hold battery for charging" with a close [^]]+\]\($re$,
    '![Choose automatic detection or a fixed duration for Battery Hold]('),
    updated_at = now()
WHERE title = 'New Feature: Battery Hold - Helps Avoid Extra Battery Wear'
  AND content ~ $re$!\[Hold Battery (card : A web interface component titled |Modal: "Hold battery for charging" with a close )[^]]+\]\($re$;

UPDATE "SystemAnnouncement"
SET title = 'What will it cost to charge the car now?', updated_at = now()
WHERE title = 'Better Load Planning, Clearer Energy Flows, and More Accurate Bills'
  AND content LIKE '%load-cost estimator%';
