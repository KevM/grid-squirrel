import type { PoolClient } from 'pg';
import { pool } from '../db';

export interface HardwareMember {
    site_id: string;
    user_id: string;
    tesla_energy_site_id: string;
    is_active: boolean;
    refresh_token: string | null;
    auth_status: string | null;
    tesla_refresh_state: string | null;
}

const memberKey = (member: HardwareMember) => `${member.site_id}\0${member.user_id}\0${member.tesla_energy_site_id}`;

const hardwareMembers = `
    SELECT m.site_id, m.user_id, m.tesla_energy_site_id,
           u.is_active, u.refresh_token, u.auth_status, u.tesla_refresh_state
    FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
    JOIN "User" u ON u.id = m.user_id
    WHERE s.tesla_hardware_id = $1`;

export async function membersForHardware(hardwareId: string): Promise<HardwareMember[]> {
    const { rows } = await pool.query<HardwareMember>(`${hardwareMembers}
        ORDER BY m.last_seen_in_tesla_at DESC, m.joined_at, m.user_id`, [hardwareId]);
    return rows;
}

// Compare identities only. Refresh state and ordering can change during Tesla calls.
export async function membershipChanged(client: PoolClient, hardwareId: string, observed: HardwareMember[]) {
    const { rows } = await client.query<HardwareMember>(hardwareMembers, [hardwareId]);
    const before = observed.map(memberKey).sort();
    const after = rows.map(memberKey).sort();
    return before.length !== after.length || before.some((key, index) => key !== after[index]);
}
