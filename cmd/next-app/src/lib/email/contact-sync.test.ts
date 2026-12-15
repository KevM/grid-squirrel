import { describe, expect, it } from 'vitest';
import {
    planContactSync,
    syncResendContacts,
    type ContactSyncDeps,
} from './contact-sync';

function segment(size: number) {
    return Array.from({ length: size }, (_, i) => ({ email: `user${i}@example.com`, id: `c${i}` }));
}

describe('planContactSync', () => {
    it('blocks deleting more than half of a segment larger than ten', () => {
        const existing = segment(11);
        const kept = existing.slice(0, 5).map(({ email }) => email);
        expect(() => planContactSync(kept, existing)).toThrow('email.contact-sync.removals-blocked');
    });

    it('allows exactly half of a large segment or all ten of a small one', () => {
        const existing = segment(12);
        const kept = existing.slice(0, 6).map(({ email }) => email);
        expect(planContactSync(kept, existing).remove).toHaveLength(6);
        expect(planContactSync([], segment(10)).remove).toHaveLength(10);
    });

    it('adds new confirmed addresses and removes contacts whose account is gone', () => {
        const plan = planContactSync(
            ['kept@example.com', 'new@example.com'],
            [
                { email: 'kept@example.com', id: 'c-kept' },
                { email: 'gone@example.com', id: 'c-gone' },
            ],
        );

        expect(plan).toEqual({ add: ['new@example.com'], remove: ['c-gone'] });
    });

    it('case and spaces do not cause a remove-and-add', () => {
        const plan = planContactSync(
            ['  Kept@Example.com '],
            [{ email: 'kept@example.com', id: 'c-kept' }],
        );

        expect(plan).toEqual({ add: [], remove: [] });
    });

    it('a contact that stays is not updated', () => {
        const plan = planContactSync(
            ['kept@example.com'],
            [{ email: 'kept@example.com', id: 'c-kept' }],
        );

        expect(plan.add).toEqual([]);
        expect(plan.remove).toEqual([]);
    });

    it('deduplicates desired addresses', () => {
        const plan = planContactSync(['new@example.com', 'NEW@example.com'], []);

        expect(plan.add).toEqual(['new@example.com']);
    });
});

interface FakeState {
    calls: string[];
    failAddFor: string[];
}

function fakeDeps(
    desired: string[],
    existing: { email: string; id: string }[],
    state: FakeState,
): ContactSyncDeps {
    return {
        listConfirmedEmails: async () => desired,
        listSegmentContacts: async () => existing,
        addContact: async (email: string) => {
            state.calls.push(`add:${email}`);
            if (state.failAddFor.includes(email)) {
                throw new Error('boom');
            }
        },
        removeContact: async (id: string) => {
            state.calls.push(`remove:${id}`);
        },
    };
}

describe('syncResendContacts', () => {
    it('aborts before writing and reports only counts for a blocked sync', async () => {
        const state: FakeState = { calls: [], failAddFor: [] };
        await expect(syncResendContacts(fakeDeps(['new@example.com'], segment(11), state)))
            .rejects.toMatchObject({ segmentSize: 11, plannedRemovals: 11 });
        expect(state.calls).toEqual([]);
    });

    it('one failed add is counted and the rest continue', async () => {
        const state: FakeState = { calls: [], failAddFor: ['bad@example.com'] };
        const result = await syncResendContacts(
            fakeDeps(['bad@example.com', 'good@example.com'], [], state),
        );

        expect(state.calls).toEqual(['add:bad@example.com', 'add:good@example.com']);
        expect(result).toEqual({ added: 1, removed: 0, kept: 0, failed: 1 });
    });

    it('reports adds, removes and kept counts', async () => {
        const state: FakeState = { calls: [], failAddFor: [] };
        const result = await syncResendContacts(
            fakeDeps(
                ['kept@example.com', 'new@example.com'],
                [
                    { email: 'kept@example.com', id: 'c-kept' },
                    { email: 'gone@example.com', id: 'c-gone' },
                ],
                state,
            ),
        );

        expect(state.calls).toEqual(['add:new@example.com', 'remove:c-gone']);
        expect(result).toEqual({ added: 1, removed: 1, kept: 1, failed: 0 });
    });

    it('counts a failed remove and keeps going', async () => {
        const state: FakeState = { calls: [], failAddFor: [] };
        const deps = fakeDeps([], [{ email: 'gone@example.com', id: 'c-gone' }], state);
        deps.removeContact = async (id: string) => {
            state.calls.push(`remove:${id}`);
            throw new Error('boom');
        };

        const result = await syncResendContacts(deps);

        expect(result).toEqual({ added: 0, removed: 0, kept: 0, failed: 1 });
    });
});
