export interface SystemAnnouncement {
    id: string;
    title: string;
    content: string;
    created_at: Date;
    updated_at: Date;
    author_id?: string;
    discord_message_id?: string;
}
