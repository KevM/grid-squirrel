import type { Resend } from 'resend';

/**
 * Daily sync of confirmed account emails into one Resend segment.
 *
 * The planner is pure. The orchestrator takes its I/O as injected deps, so the
 * sync can be tested without the network. The script wires the real Resend and
 * database calls (scripts/sync-resend-contacts.ts).
 *
 * A contact that stays in the segment is never touched, so Resend keeps its
 * `unsubscribed` state. A contact whose account is gone is deleted outright,
 * opt-out included (user decision, 2026-12-15).
 */

export interface SegmentContact {
    email: string;
    id: string;
}

export interface ContactSyncPlan {
    /** Normalized addresses to create in the segment. */
    add: string[];
    /** Resend contact ids to delete. */
    remove: string[];
}

export class ContactRemovalsBlocked extends Error {
    constructor(readonly segmentSize: number, readonly plannedRemovals: number) {
        super('email.contact-sync.removals-blocked');
    }
}

// Never forward response messages or arbitrary exception names into Actions logs.
export class ContactRequestError extends Error {
    constructor(code: string) {
        super(/^[a-z][a-z_]{0,63}$/.test(code) ? code : 'unknown_error');
        this.name = this.message;
    }
}

export interface ContactSyncDeps {
    onFailure?(operation: 'add' | 'remove', code: string): void;
    listConfirmedEmails(): Promise<string[]>;
    listSegmentContacts(): Promise<SegmentContact[]>;
    addContact(email: string): Promise<void>;
    removeContact(id: string): Promise<void>;
}

export interface ContactSyncResult {
    added: number;
    removed: number;
    kept: number;
    failed: number;
}

function normalize(address: string): string {
    return address.trim().toLowerCase();
}

export function planContactSync(
    desired: string[],
    existing: SegmentContact[],
): ContactSyncPlan {
    const wanted = new Set(desired.map(normalize).filter((email) => email.length > 0));
    const present = new Set(existing.map((contact) => normalize(contact.email)));

    const add = [...wanted].filter((email) => !present.has(email));
    const remove = existing
        .filter((contact) => !wanted.has(normalize(contact.email)))
        .map((contact) => contact.id);

    // A wrong database or segment could otherwise erase most of the audience.
    if (existing.length > 10 && remove.length > existing.length / 2) {
        throw new ContactRemovalsBlocked(existing.length, remove.length);
    }

    return { add, remove };
}

export async function syncResendContacts(deps: ContactSyncDeps): Promise<ContactSyncResult> {
    const desired = await deps.listConfirmedEmails();
    const existing = await deps.listSegmentContacts();
    const plan = planContactSync(desired, existing);

    const result: ContactSyncResult = {
        added: 0,
        removed: 0,
        kept: existing.length - plan.remove.length,
        failed: 0,
    };

    for (const email of plan.add) {
        try {
            await deps.addContact(email);
            result.added += 1;
        } catch (error) {
            result.failed += 1;
            deps.onFailure?.('add', error instanceof ContactRequestError ? error.name : 'unknown_error');
        }
    }

    for (const id of plan.remove) {
        try {
            await deps.removeContact(id);
            result.removed += 1;
        } catch (error) {
            result.failed += 1;
            deps.onFailure?.('remove', error instanceof ContactRequestError ? error.name : 'unknown_error');
        }
    }

    return result;
}

/** One pacing budget for an entire sequential run, including page fetches and retries. */
export function resendRequester() {
    let nextRequestAt = 0;
    return async function request<T extends { error: { name: string } | null; headers: Record<string, string> | null }>(
        call: () => Promise<T>,
    ): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            const wait = nextRequestAt - Date.now();
            if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
            nextRequestAt = Date.now() + 550;
            const response = await call();
            if (response.error?.name !== 'rate_limit_exceeded') return response;
            const retryAfter = Number(response.headers?.['retry-after']) || 0;
            nextRequestAt = Date.now() + 1000 * Math.max(2 ** attempt, retryAfter);
            if (attempt === 2) return response;
        }
    };
}

export function resendContactDeps(
    resend: Resend, segmentId: string, request = resendRequester(),
): Omit<ContactSyncDeps, 'listConfirmedEmails'> {
    const { contacts } = resend;
    return {
        async listSegmentContacts() {
            const existing: SegmentContact[] = [];
            let after: string | undefined;
            for (;;) {
                const { data, error } = await request(() => contacts.list({
                    segmentId, limit: 100, ...(after ? { after } : {}),
                }));
                if (error) throw new ContactRequestError(error.name);
                for (const { email, id } of data.data) existing.push({ email, id });
                if (!data.has_more) return existing;
                if (data.data.length === 0) throw new ContactRequestError('incomplete_contact_page');
                after = data.data[data.data.length - 1].id;
            }
        },
        async addContact(email) {
            // Only create a new contact on an explicit miss. Linking by ID preserves opt-outs.
            // The SDK interpolates this value directly into the URL path.
            const found = await request(() => contacts.get({ email: encodeURIComponent(email) }));
            if (found.error && found.error.name !== 'not_found') throw new ContactRequestError(found.error.name);
            const { error } = found.data
                ? await request(() => contacts.segments.add({ contactId: found.data.id, segmentId }))
                : await request(() => contacts.create({ email, segments: [{ id: segmentId }] }));
            if (error) throw new ContactRequestError(error.name);
        },
        async removeContact(id) {
            const { error } = await request(() => contacts.remove({ id }));
            if (error) throw new ContactRequestError(error.name);
        },
    };
}
