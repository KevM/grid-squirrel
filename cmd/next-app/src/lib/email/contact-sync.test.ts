import { Resend } from 'resend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    planContactSync,
    resendContactDeps,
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

describe('Resend contact requests', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    function setup(...responses: Response[]) {
        vi.useFakeTimers({ now: 0 });
        const requests: { method: string; path: string; time: number }[] = [];
        vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
            requests.push({ method: options.method ?? 'GET', path: new URL(url).pathname, time: Date.now() });
            const response = responses.shift();
            if (!response) throw new Error('Unexpected request');
            return response;
        });
        return { requests, deps: resendContactDeps(new Resend('re_test'), 'users') };
    }

    const missing = () => Response.json({ name: 'not_found' }, { status: 404 });
    const throttled = (seconds = 0) => Response.json({ name: 'rate_limit_exceeded' }, {
        status: 429, headers: { 'retry-after': String(seconds) },
    });

    it('reports the provider code for a failed list without including the response message', async () => {
        const { deps } = setup(Response.json({ name: 'invalid_api_key', message: 'private@example.com' }, { status: 403 }));
        await expect(deps.listSegmentContacts()).rejects.toMatchObject({ name: 'invalid_api_key', message: 'invalid_api_key' });
    });

    it('reports only operation and safe error code for individual failures', async () => {
        const { deps } = setup(
            Response.json({ data: [{ id: 'gone', email: 'gone@example.com' }], has_more: false }),
            Response.json({ name: 'validation_error', message: 'private@example.com' }, { status: 422 }),
            Response.json({ name: 'unexpected@example.com' }, { status: 500 }),
        );
        const onFailure = vi.fn();
        const result = syncResendContacts({ ...deps, listConfirmedEmails: async () => ['new@example.com'], onFailure });
        await vi.runAllTimersAsync();
        expect(await result).toMatchObject({ failed: 2 });
        expect(onFailure.mock.calls).toEqual([['add', 'validation_error'], ['remove', 'unknown_error']]);
    });

    it('paces all pages, lookups, links, creations and deletions without updating existing opt-outs', async () => {
        const { requests, deps } = setup(
            Response.json({ data: [{ email: 'gone@example.com', id: 'gone' }], has_more: true }),
            Response.json({ data: [], has_more: false }),
            Response.json({ id: 'existing', unsubscribed: true }), Response.json({ id: 'users' }),
            missing(), Response.json({ id: 'created' }), Response.json({ deleted: true }),
        );
        const result = syncResendContacts({
            ...deps, listConfirmedEmails: async () => ['existing#1@example.com', 'new@example.com'],
        });
        await vi.runAllTimersAsync();
        expect(await result).toEqual({ added: 2, removed: 1, failed: 0, kept: 0 });
        expect(requests[2].path).toBe('/contacts/existing%231%40example.com');
        expect(requests.map(r => r.time)).toEqual([0, 550, 1100, 1650, 2200, 2750, 3300]);
        expect(requests.filter(r => r.method !== 'GET').map(r => r.path))
            .toEqual(['/contacts/existing/segments/users', '/contacts', '/contacts/gone']);
    });

    it('retries the same request with backoff, respecting a longer Retry-After', async () => {
        const { requests, deps } = setup(missing(), throttled(3), throttled(), Response.json({ id: 'created' }));
        const result = deps.addContact('new@example.com');
        await vi.runAllTimersAsync();
        await result;
        expect(requests.slice(1).map(r => [r.path, r.time]))
            .toEqual([['/contacts', 550], ['/contacts', 3550], ['/contacts', 5550]]);
    });

    it('stops after two retries and never links after a failed create', async () => {
        const { requests, deps } = setup(missing(), throttled(), throttled(), throttled());
        const result = expect(deps.addContact('new@example.com')).rejects.toThrow('rate_limit_exceeded');
        await vi.runAllTimersAsync();
        await result;
        expect(requests.slice(1).map(r => r.path)).toEqual(['/contacts', '/contacts', '/contacts']);
    });

    it('does not retry or redirect a non-rate-limit error', async () => {
        const { requests, deps } = setup(missing(), Response.json({ name: 'internal_server_error' }, { status: 500 }));
        const result = expect(deps.addContact('new@example.com')).rejects.toThrow('internal_server_error');
        await vi.runAllTimersAsync();
        await result;
        expect(requests).toHaveLength(2);
    });
});
