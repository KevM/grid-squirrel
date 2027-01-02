# Announcements

The API checks origin, administrator access and input before calling [publishing](server/publish.ts).
The [repository](server/announcement-repo.ts) is the source of truth for the news page, login,
RSS and the header. Use the shared [contract](contracts/announcement.ts) for UI types.

Discord delivery is production-only and best effort. Use the row returned by the write to
update Discord. Attaching a message ID must never overwrite a later content edit.
The [news metadata](presentation/news-metadata.ts) belongs to the news page. Email announcements
use the separate [email kit](../../lib/email/announcements/README.md).

[Announcement management](components/SystemAnnouncementsManager.tsx) owns the published list and draft selection. Each [editor](components/AnnouncementEditor.tsx) owns its fields, preview and image insertion until the user switches drafts. The [browser client](components/announcement-client.ts) handles requests and upload status codes.
