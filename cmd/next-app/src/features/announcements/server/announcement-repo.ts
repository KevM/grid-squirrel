import { getDb } from '@/lib/db';
import type { SystemAnnouncement } from '../contracts/announcement';

export class AnnouncementRepo {
    // === Queries ===
    async getAll(limit: number = 50): Promise<SystemAnnouncement[]> {
        const query = `
            SELECT * FROM "SystemAnnouncement"
            ORDER BY created_at DESC
            LIMIT $1
        `;
        const result = await getDb().query(query, [limit]);
        return result.rows;
    }

    async getLatest(): Promise<SystemAnnouncement | null> {
        const query = `
            SELECT * FROM "SystemAnnouncement"
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const result = await getDb().query(query);
        return result.rows[0] || null;
    }

    // === Commands ===
    async create(title: string, content: string, authorId?: string, createdAt?: Date): Promise<SystemAnnouncement> {
        const query = `
            INSERT INTO "SystemAnnouncement" (title, content, author_id, created_at, updated_at)
            VALUES ($1, $2, $3, COALESCE($4, NOW()), NOW())
            RETURNING *
        `;
        const values = [title, content, authorId, createdAt];
        const result = await getDb().query(query, values);
        return result.rows[0];
    }

    async update(id: string, title: string, content: string, createdAt?: Date): Promise<SystemAnnouncement | null> {
        const query = `
            UPDATE "SystemAnnouncement"
            SET title = $2, content = $3, created_at = COALESCE($4, created_at), updated_at = NOW()
            WHERE id = $1
            RETURNING *
        `;
        const result = await getDb().query(query, [id, title, content, createdAt]);
        return result.rows[0] || null;
    }

    // A webhook can finish after a concurrent edit. Never write the original title or content back.
    async attachDiscordMessage(id: string, messageId: string): Promise<SystemAnnouncement | null> {
        const result = await getDb().query(
            'UPDATE "SystemAnnouncement" SET discord_message_id = $2 WHERE id = $1 RETURNING *',
            [id, messageId]
        );
        return result.rows[0] ?? null;
    }

    async delete(id: string): Promise<string | null> {
        const result = await getDb().query(
            'DELETE FROM "SystemAnnouncement" WHERE id = $1 RETURNING discord_message_id', [id]
        );
        return result.rows[0]?.discord_message_id ?? null;
    }
}
