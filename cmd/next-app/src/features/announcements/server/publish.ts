import { AnnouncementRepo } from './announcement-repo';
import { deleteDiscordAnnouncement, sendDiscordAnnouncement, updateDiscordAnnouncement } from './discord';

const repo = new AnnouncementRepo();

interface Draft {
    title: string;
    content: string;
    createdAt?: Date;
}

export async function publishAnnouncement({ title, content, createdAt }: Draft, authorId?: string) {
    const post = await repo.create(title, content, authorId, createdAt);
    try {
        const message = await sendDiscordAnnouncement(post);
        if (message) return await repo.attachDiscordMessage(post.id, message) ?? post;
    } catch {
        console.error('Failed to send/save Discord notification');
    }
    return post;
}

export async function editAnnouncement(id: string, { title, content, createdAt }: Draft) {
    const post = await repo.update(id, title, content, createdAt);
    if (post?.discord_message_id) {
        await updateDiscordAnnouncement(post.discord_message_id, post)
            .catch(() => console.error('Failed to update Discord message'));
    }
    return post;
}

export async function removeAnnouncement(id: string) {
    const message = await repo.delete(id);
    if (message) {
        await deleteDiscordAnnouncement(message).catch(() => console.error('Failed to delete Discord message'));
    }
}
