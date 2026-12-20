
import type { SystemAnnouncement } from './announcement-repo';
import { getAppBaseUrl } from './url-utils';

function announcementWebhook() {
    if (process.env.VERCEL_ENV !== 'production') return;
    return process.env.DISCORD_ANNOUNCEMENTS_WEBHOOK_URL?.trim();
}
const APP_URL = getAppBaseUrl();

function extractFirstImage(content: string): string | undefined {
    const match = content.match(/!\[.*?\]\((https?:\/\/.*?)\)/);
    return match ? match[1] : undefined;
}

function stripImages(content: string): string {
    return content.replace(/!\[.*?\]\(https?:\/\/.*?\)/g, '').trim();
}

export async function sendDiscordAnnouncement(announcement: SystemAnnouncement): Promise<string | undefined> {
    const webhook = announcementWebhook();
    if (!webhook) return;

    const newsUrl = `${APP_URL}/news`;

    const imageUrl = extractFirstImage(announcement.content);
    const cleanContent = stripImages(announcement.content);

    const description = cleanContent.length > 500
        ? cleanContent.substring(0, 497) + '...'
        : cleanContent;

    const payload = {
        username: "Grid Squirrel Announcements",
        embeds: [{
            title: `📢 ${announcement.title}`,
            url: newsUrl,
            description: description,
            color: 0x5865F2, // Discord Blurple
            image: imageUrl ? { url: imageUrl } : undefined,
            footer: {
                text: "Grid Squirrel Admin"
            },
            timestamp: new Date().toISOString(),
            fields: [
                {
                    name: "Read more",
                    value: `[in the news feed](${newsUrl})`
                }
            ]
        }]
    };

    try {
        const url = new URL(webhook);
        url.searchParams.append('wait', 'true');

        const response = await fetch(url.toString(), {
            redirect: 'error',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            console.error(`Failed to send Discord notification: ${response.status}`);
            return undefined;
        }

        const data = await response.json();
        return data.id;
    } catch {
        console.error('Error sending Discord notification');
        return undefined;
    }
}

export async function updateDiscordAnnouncement(messageId: string, announcement: SystemAnnouncement): Promise<void> {
    const webhook = announcementWebhook();
    if (!webhook) return;

    const newsUrl = `${APP_URL}/news`;
    const imageUrl = extractFirstImage(announcement.content);
    const cleanContent = stripImages(announcement.content);

    const description = cleanContent.length > 500
        ? cleanContent.substring(0, 497) + '...'
        : cleanContent;

    const payload = {
        embeds: [{
            title: `📢 ${announcement.title} (Edited)`,
            url: newsUrl,
            description: description,
            color: 0x5865F2,
            image: imageUrl ? { url: imageUrl } : undefined,
            footer: {
                text: "Grid Squirrel Admin"
            },
            timestamp: new Date().toISOString(),
            fields: [
                {
                    name: "Read more",
                    value: `[in the news feed](${newsUrl})`
                }
            ]
        }]
    };

    try {
        const response = await fetch(`${webhook}/messages/${messageId}`, {
            redirect: 'error',
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            console.error(`Failed to update Discord notification: ${response.status}`);
        }
    } catch {
        console.error('Error updating Discord notification');
    }
}

export async function deleteDiscordAnnouncement(messageId: string): Promise<void> {
    const webhook = announcementWebhook();
    if (!webhook) return;

    try {
        const response = await fetch(`${webhook}/messages/${messageId}`, {
            redirect: 'error',
            method: 'DELETE',
        });

        if (!response.ok) {
            console.error(`Failed to delete Discord notification: ${response.status}`);
        }
    } catch {
        console.error('Error deleting Discord notification');
    }
}
