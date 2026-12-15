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

export interface ContactSyncDeps {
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
        } catch {
            result.failed += 1;
        }
    }

    for (const id of plan.remove) {
        try {
            await deps.removeContact(id);
            result.removed += 1;
        } catch {
            result.failed += 1;
        }
    }

    return result;
}
