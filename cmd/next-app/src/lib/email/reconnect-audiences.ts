import { ContactRequestError, resendContactDeps, resendRequester, type SegmentContact } from './contact-sync';
import type { Resend } from 'resend';

/**
 * Recipients of the two reconnect notices in `emails/`: accounts retired by the legacy cutover.
 *
 * Production has the addresses and who has come back since. It can't say who had a TRMNL display, because the
 * cutover deleted those installations, so that comes from the last backup before it.
 */
export const AUDIENCES = ['trmnl', 'other'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const SEGMENT_NAMES: Record<Audience, string> = {
    trmnl: 'Reconnect notice: TRMNL',
    other: 'Reconnect notice: other',
};

/** Why a retired account gets no email. */
export const EXCLUSIONS = ['returned', 'left', 'no_address', 'unsubscribed'] as const;
export type Exclusion = (typeof EXCLUSIONS)[number];

/** Fixed messages without personal details, safe to print in a public Actions log. */
export class AudienceError extends Error {}

export interface RetiredAccount {
    account_id: string;
    address: string | null;
    exclusion: 'returned' | 'left' | null;
}

/**
 * One row per retired account that still exists. Signing in by email is not enough to count as returned: Tesla
 * still has to be reconnected, which is what the notice asks for. Someone who confirmed a different address gets
 * nothing, because the Tesla one may no longer be theirs. Someone may come back through another account, so a
 * match on address or Powerwall counts as returned too. Setting up a retired Powerwall from another account
 * clears the old row's hardware id, and every retired row had one at the cutover, so a missing id also means it
 * is back.
 */
export const RETIRED_ACCOUNTS_SQL = `
    SELECT u.id AS account_id, nullif(lower(btrim(u.tesla_email)), '') AS address, CASE
        WHEN u.is_active IS NOT TRUE OR u.tesla_disconnected_at IS NOT NULL
          OR EXISTS (SELECT FROM "HomeMembershipRemoval" r WHERE r.account_id=u.id) THEN 'left'
        WHEN u.auth_status IS DISTINCT FROM 'revoked' OR u.auth_restored_at > c.activated_at
          OR lower(btrim(u.email)) <> lower(btrim(u.tesla_email))
          OR EXISTS (SELECT FROM "SiteMember" m WHERE m.user_id=u.id)
          OR EXISTS (SELECT FROM "HomeMembership" h WHERE h.account_id=u.id)
          OR EXISTS (SELECT FROM "User" o WHERE o.id<>u.id
              AND lower(btrim(u.tesla_email)) IN (lower(btrim(o.email)), lower(btrim(o.tesla_email))))
          OR EXISTS (SELECT FROM "LegacyCutoffSystem" l JOIN "Site" old ON old.id=l.energy_system_id
              WHERE l.account_id=u.id AND (old.tesla_hardware_id IS NULL OR EXISTS (SELECT FROM "Site" s
                  WHERE s.tesla_hardware_id=old.tesla_hardware_id AND s.legacy_retired_at IS NULL))) THEN 'returned'
    END AS exclusion
    FROM "LegacyCutoffAccount" c JOIN "User" u ON u.id=c.account_id
    WHERE c.activated_at IS NOT NULL`;

export interface BackupAccounts {
    accounts: Set<string>;
    /** Accounts with a paired display. A setup that was never finished has no `uuid`. */
    paired: Set<string>;
}

/** Reads only account ids and pairing from a pg_dump data file. */
export async function readBackupAccounts(lines: AsyncIterable<string>): Promise<BackupAccounts> {
    const found: BackupAccounts = { accounts: new Set(), paired: new Set() };
    const seen = new Set<string>();
    let table: string | undefined;
    let columns: string[] = [];
    for await (const line of lines) {
        if (table === undefined) {
            const header = /^COPY "?public"?\."?(\w+)"? \((.*)\) FROM stdin;$/.exec(line);
            if (!header) continue;
            table = header[1];
            columns = header[2].split(',').map(name => name.trim().replace(/"/g, ''));
        } else if (line === '\\.') {
            seen.add(table);
            table = undefined;
        } else if (table === 'User' || table === 'TrmnlInstallation') {
            const values = line.split('\t');
            const value = (name: string) => {
                const at = columns.indexOf(name);
                if (at < 0 || values[at] === undefined) throw new AudienceError(`The backup has no ${table}.${name}`);
                return values[at] === '\\N' ? null : values[at];
            };
            if (table === 'User') {
                const id = value('id');
                if (id) found.accounts.add(id);
            } else {
                const id = value('installed_by_user_id');
                if (id && value('uuid')) found.paired.add(id);
            }
        }
    }
    if (table !== undefined || !seen.has('User') || !seen.has('TrmnlInstallation')) {
        throw new AudienceError('The backup is incomplete');
    }
    return found;
}

export interface AudiencePlan {
    recipients: Record<Audience, string[]>;
    excluded: Record<Exclusion, number>;
}

export function planAudiences(retired: RetiredAccount[], backup: BackupAccounts, unsubscribed: Set<string>): AudiencePlan {
    if (retired.length === 0) throw new AudienceError('No retired accounts. Check the database.');
    if (retired.some(a => !backup.accounts.has(a.account_id))) throw new AudienceError('A retired account is missing from the backup');
    // An empty group means the wrong backup, not that nobody had a display.
    if (!retired.some(a => backup.paired.has(a.account_id))) throw new AudienceError('The backup has no paired displays');

    const plan: AudiencePlan = {
        recipients: { trmnl: [], other: [] },
        excluded: { returned: 0, left: 0, no_address: 0, unsubscribed: 0 },
    };
    const planned = new Set<string>();
    for (const { account_id, address, exclusion } of retired) {
        if (exclusion) plan.excluded[exclusion] += 1;
        else if (!address) plan.excluded.no_address += 1;
        else if (unsubscribed.has(address)) plan.excluded.unsubscribed += 1;
        else {
            if (planned.has(address)) throw new AudienceError('Two retired accounts share an address');
            planned.add(address);
            plan.recipients[backup.paired.has(account_id) ? 'trmnl' : 'other'].push(address);
        }
    }
    return plan;
}

/** An upload has to name the counts that were approved, so a list that changed since stops it. */
export function assertApproved(plan: AudiencePlan, approved: Record<Audience, string | undefined>) {
    for (const audience of AUDIENCES) {
        if (approved[audience]?.trim() !== String(plan.recipients[audience].length)) {
            throw new AudienceError(`The ${audience} count differs from the approved one. Review a new dry run.`);
        }
    }
}

export interface SegmentResult { added: number; removed: number; kept: number; failed: number }

/** Resend calls on one shared pace. Only `fillSegments` writes. */
export function audienceContacts(resend: Resend) {
    const request = resendRequester();

    async function pages<T extends { id: string }>(
        list: (page: { limit: number; after?: string }) => Promise<{
            data: { data: T[]; has_more: boolean } | null; error: { name: string } | null; headers: Record<string, string> | null;
        }>,
    ): Promise<T[]> {
        const all: T[] = [];
        for (;;) {
            const after = all.at(-1)?.id;
            const { data, error } = await request(() => list({ limit: 100, ...(after ? { after } : {}) }));
            if (error || !data) throw new ContactRequestError(error?.name ?? 'empty_response');
            all.push(...data.data);
            if (!data.has_more) return all;
            if (data.data.length === 0) throw new ContactRequestError('incomplete_page');
        }
    }

    async function segmentId(name: string, segments: { id: string; name: string }[]): Promise<string> {
        const matches = segments.filter(s => s.name === name);
        if (matches.length > 1) throw new AudienceError('Two Resend segments have the same notice name');
        if (matches[0]) return matches[0].id;
        const { data, error } = await request(() => resend.segments.create({ name }));
        if (error || !data) throw new ContactRequestError(error?.name ?? 'empty_response');
        return data.id;
    }

    return {
        /** Matched here rather than looked up one by one, so a dry run sends Resend no addresses. */
        async unsubscribed(): Promise<Set<string>> {
            const contacts = await pages(page => resend.contacts.list(page));
            return new Set(contacts.filter(c => c.unsubscribed).map(c => c.email.trim().toLowerCase()));
        },

        async fillSegments(recipients: Record<Audience, string[]>): Promise<Record<Audience, SegmentResult>> {
            const segments = await pages(page => resend.segments.list(page));
            // Both have to exist before anyone is added: the plan limits how many segments there can be.
            const ids = {
                trmnl: await segmentId(SEGMENT_NAMES.trmnl, segments),
                other: await segmentId(SEGMENT_NAMES.other, segments),
            };
            const results = {} as Record<Audience, SegmentResult>;
            for (const audience of AUDIENCES) {
                results[audience] = await fill(ids[audience], recipients[audience]);
            }
            return results;
        },
    };

    async function fill(id: string, addresses: string[]): Promise<SegmentResult> {
        const deps = resendContactDeps(resend, id, request);
        const existing: SegmentContact[] = await deps.listSegmentContacts();
        const present = new Set(existing.map(c => c.email.trim().toLowerCase()));
        const wanted = new Set(addresses);
        const stale = existing.filter(c => !wanted.has(c.email.trim().toLowerCase()));
        const result: SegmentResult = { added: 0, removed: 0, kept: existing.length - stale.length, failed: 0 };
        const attempt = async (outcome: 'added' | 'removed', call: () => Promise<void>) => {
            try {
                await call();
                result[outcome] += 1;
            } catch {
                result.failed += 1;
            }
        };
        // Someone who came back leaves the segment, but stays a contact: they may be in the users segment by now.
        for (const contact of stale) {
            await attempt('removed', async () => {
                const { error } = await request(() => resend.contacts.segments.remove({ contactId: contact.id, segmentId: id }));
                if (error) throw new ContactRequestError(error.name);
            });
        }
        for (const address of addresses.filter(a => !present.has(a))) await attempt('added', () => deps.addContact(address));
        return result;
    }
}
