import { Resend } from 'resend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    assertApproved, audienceContacts, planAudiences, readBackupAccounts, type BackupAccounts, type RetiredAccount,
} from './reconnect-audiences';

async function* lines(text: string) { yield* text.split('\n'); }

const users = 'COPY "public"."User" ("id", "tesla_email") FROM stdin;\na\tprivate@example.com\nb\t\\N\nc\t\\N\n\\.';
const installs = 'COPY public."TrmnlInstallation" (id, uuid, json, installed_by_user_id) FROM stdin;\n1\tdevice\t{"x":"\\\\t"}\ta\n2\t\\N\t{}\tb\n3\tdevice\t{}\t\\N\n\\.';

describe('readBackupAccounts', () => {
    it('finds accounts with a paired display, not unfinished setups', async () => {
        const { accounts, paired } = await readBackupAccounts(lines(`SET x;\n${users}\n\n${installs}\n`));
        expect([...accounts]).toEqual(['a', 'b', 'c']);
        expect([...paired]).toEqual(['a']);
    });

    it.each([
        ['cut off', `${installs}\n${users.slice(0, -3)}`], ['missing a table', users],
        ['missing a column', `${users}\n${installs.replace('uuid', 'other')}`],
    ])('rejects a backup that is %s', async (_name, data) => {
        await expect(readBackupAccounts(lines(data))).rejects.toThrow(/backup/);
    });
});

const backup: BackupAccounts = { accounts: new Set(['a', 'b', 'c', 'd', 'e', 'f']), paired: new Set(['a', 'c']) };
const account = (account_id: string, address: string | null = `${account_id}@example.com`, exclusion: RetiredAccount['exclusion'] = null) =>
    ({ account_id, address, exclusion });

describe('planAudiences', () => {
    it('splits by display and counts everyone left out once', () => {
        expect(planAudiences([
            account('a'), account('b'), account('c', 'c@example.com', 'returned'),
            account('d', null, 'left'), account('e', null), account('f'),
        ], backup, new Set(['f@example.com']))).toEqual({
            recipients: { trmnl: ['a@example.com'], other: ['b@example.com'] },
            excluded: { returned: 1, left: 1, no_address: 1, unsubscribed: 1 },
        });
    });

    it('stops when the database and backup do not match, without naming anyone', () => {
        expect(() => planAudiences([], backup, new Set())).toThrow('No retired accounts');
        expect(() => planAudiences([account('a'), account('new')], backup, new Set())).toThrow(/^A retired account is missing from the backup$/);
        expect(() => planAudiences([account('b')], backup, new Set())).toThrow('no paired displays');
        expect(() => planAudiences([account('a'), account('b', 'a@example.com')], backup, new Set())).toThrow(/^Two retired accounts share an address$/);
    });
});

describe('assertApproved', () => {
    const plan = planAudiences([account('a'), account('b')], backup, new Set());

    it('accepts only the approved counts', () => {
        expect(() => assertApproved(plan, { trmnl: '1', other: ' 1 ' })).not.toThrow();
        for (const approved of [{ trmnl: '1', other: '2' }, { trmnl: '', other: '1' }, { trmnl: undefined, other: undefined }]) {
            expect(() => assertApproved(plan, approved)).toThrow(/approved/);
        }
    });
});

describe('audienceContacts', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    /** A small in-memory Resend, so the tests check the outcome rather than a script of responses. */
    function setup({ segments = {} as Record<string, string[]>, unsubscribed = [] as string[], maxSegments = 9, failFor = '' } = {}) {
        vi.useFakeTimers({ now: 0 });
        const requests: { method: string; path: string; time: number }[] = [];
        const contacts = [...new Set([...Object.values(segments).flat(), ...unsubscribed])];
        const members = new Map(Object.entries(segments).map(([name, m]) => [name, new Set(m)]));
        const fail = (name: string, status: number) => Response.json({ name, message: 'private@example.com' }, { status });
        vi.stubGlobal('fetch', async (input: string, options: RequestInit) => {
            const url = new URL(input);
            const method = options.method ?? 'GET';
            const [root, id, sub, segment] = url.pathname.slice(1).split('/').map(decodeURIComponent);
            requests.push({ method, path: `/${[root, id, sub, segment].filter(Boolean).join('/')}`, time: Date.now() });
            const body = options.body ? JSON.parse(String(options.body)) : {};
            const contact = (email: string) => ({ id: email, email, unsubscribed: unsubscribed.includes(email) });
            if (root === 'segments' && method === 'GET' && !id) return Response.json({ data: [...members.keys()].map(name => ({ id: name, name })), has_more: false });
            if (root === 'segments' && method === 'GET') return Response.json({ data: [...members.get(id) ?? []].map(contact), has_more: false });
            if (root === 'segments') {
                if (members.size >= maxSegments) return fail('validation_error', 422);
                members.set(body.name, new Set());
                return Response.json({ id: body.name });
            }
            if (sub && method === 'DELETE') { members.get(segment)?.delete(id); return Response.json({ id }); }
            if (sub) { members.get(segment)?.add(id); return Response.json({ id }); }
            if (method === 'POST') {
                if (body.email === failFor) return fail('validation_error', 422);
                contacts.push(body.email);
                for (const s of body.segments) members.get(s.id)?.add(body.email);
                return Response.json({ id: body.email });
            }
            if (id) return contacts.includes(id) ? Response.json(contact(id)) : fail('not_found', 404);
            // Two pages, so a missed second page would lose an opt-out.
            const after = url.searchParams.get('after');
            const start = after ? contacts.indexOf(after) + 1 : 0;
            const inSegment = url.searchParams.get('segment_id');
            const all = inSegment ? [...members.get(inSegment) ?? []] : contacts;
            return Response.json({ data: all.slice(start, start + 1).map(contact), has_more: start + 1 < all.length });
        });
        return { requests, members, contacts, deps: audienceContacts(new Resend('re_test')) };
    }

    const finish = async <T>(result: Promise<T>) => {
        result.catch(() => {});
        await vi.runAllTimersAsync();
        return result;
    };
    const writes = (requests: { method: string }[]) => requests.filter(r => r.method !== 'GET');

    it('reads opt-outs from every page without writing or sending an address', async () => {
        const { requests, deps } = setup({ segments: { users: ['a@example.com'] }, unsubscribed: ['Out@example.com'] });
        expect(await finish(deps.unsubscribed())).toEqual(new Set(['out@example.com']));
        expect(requests.map(r => [r.method, r.path])).toEqual([['GET', '/contacts'], ['GET', '/contacts']]);
    });

    it('creates both segments, then adds each group at one pace', async () => {
        const { requests, members, deps } = setup();
        const result = await finish(deps.fillSegments({ trmnl: ['a@example.com'], other: ['b@example.com'] }));
        expect(result).toEqual({
            trmnl: { added: 1, removed: 0, kept: 0, failed: 0 }, other: { added: 1, removed: 0, kept: 0, failed: 0 },
        });
        expect([...members]).toEqual([
            ['Reconnect notice: TRMNL', new Set(['a@example.com'])], ['Reconnect notice: other', new Set(['b@example.com'])],
        ]);
        expect(writes(requests).slice(0, 2).map(r => 'path' in r && r.path)).toEqual(['/segments', '/segments']);
        expect(requests.every((r, i) => i === 0 || r.time - requests[i - 1].time >= 550)).toBe(true);
    });

    it('adds nobody when the plan has no room for both segments', async () => {
        const { requests, members, deps } = setup({ segments: { users: [], general: [] }, maxSegments: 3 });
        await expect(finish(deps.fillSegments({ trmnl: ['a@example.com'], other: ['b@example.com'] }))).rejects.toThrow(/^validation_error$/);
        expect(writes(requests)).toHaveLength(2);
        expect([...members.values()].every(m => m.size === 0)).toBe(true);
    });

    it('drops someone who returned from the notice only, and can be run again', async () => {
        const { members, contacts, deps } = setup({ segments: {
            users: ['back@example.com'], 'Reconnect notice: TRMNL': ['back@example.com', 'a@example.com'], 'Reconnect notice: other': [],
        } });
        const result = await finish(deps.fillSegments({ trmnl: ['a@example.com'], other: [] }));
        expect(result.trmnl).toEqual({ added: 0, removed: 1, kept: 1, failed: 0 });
        expect(members.get('users')).toEqual(new Set(['back@example.com']));
        expect(contacts).toContain('back@example.com');
    });

    it('counts a failed contact and carries on', async () => {
        const { deps } = setup({ failFor: 'bad@example.com' });
        const result = await finish(deps.fillSegments({ trmnl: ['bad@example.com', 'a@example.com'], other: [] }));
        expect(result.trmnl).toEqual({ added: 1, removed: 0, kept: 0, failed: 1 });
    });
});
