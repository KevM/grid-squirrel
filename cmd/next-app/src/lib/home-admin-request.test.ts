import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assignedHomeNotices, changeHomeAdminRequest, readHomeAdminRequest } from './home-admin-request';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ pool: { query } }));
const session = { id: 'member', sessionVersion: 3 };
beforeEach(() => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'self-service');
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'off');
    query.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });

it('uses the single scoped reader and self-service decision without an operator offer', async () => {
    const form = { status: 'claimable', key: 'form', withdrawKey: '' };
    query.mockResolvedValueOnce({ rows: [form] }).mockResolvedValueOnce({ rows: [{ changed: true }] });
    const loaded = await readHomeAdminRequest('home', session);
    expect(loaded).toEqual({ ...form, dismissKey: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.read_home_admin_request'), ['home', 'member', 3, 'self-service']);
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.accept_home_admin'), ['home', 'member', 3, 'form']);
    expect(query).toHaveBeenCalledTimes(2);

    // dismissKey stays stable across session_version changes and differs across accounts.
    query.mockResolvedValueOnce({ rows: [{ status: 'approved', key: 'rotated', withdrawKey: '' }] });
    const rotated = await readHomeAdminRequest('home', { id: 'member', sessionVersion: 4 });
    query.mockResolvedValueOnce({ rows: [{ status: 'approved', key: 'other', withdrawKey: '' }] });
    const other = await readHomeAdminRequest('home', { id: 'other-member', sessionVersion: 1 });
    expect(rotated?.dismissKey).toBe(loaded?.dismissKey);
    expect(other?.dismissKey).not.toBe(loaded?.dismissKey);
});

it('falls back to claim_home_admin in self-service mode so staged operator offers stay claimable', async () => {
    query.mockResolvedValueOnce({ rows: [{ changed: false }] }).mockResolvedValueOnce({ rows: [{ changed: true }] });
    expect(await changeHomeAdminRequest('home', session, 'offer-key', 'claim')).toBe(true);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('public.accept_home_admin'), ['home', 'member', 3, 'offer-key']);
    expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('public.claim_home_admin'), ['home', 'member', 3, 'offer-key']);
});

it('keeps shared Homes out of self-service and preserves withdrawal for stale requests', async () => {
    const status = (status: string) => ({ rows: [{ status, key: 'key', withdrawKey: 'withdraw' }] });
    query.mockResolvedValueOnce(status('available'));
    expect(await readHomeAdminRequest('home', session)).toBeNull();
    query.mockResolvedValueOnce(status('stale'));
    expect(await readHomeAdminRequest('home', session)).toMatchObject(status('held').rows[0]);
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'on');
    query.mockResolvedValueOnce(status('available'));
    expect(await readHomeAdminRequest('home', session)).toMatchObject(status('available').rows[0]);
});

it('keeps preapproval mode separate and fails closed on rollback', async () => {
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'on');
    query.mockResolvedValueOnce({ rows: [] });
    expect(await readHomeAdminRequest('home', session)).toBeNull();
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(false);
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('legacy_admin_notice'), ['home', 'member', 3, 'notice']);
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'on');
    query.mockResolvedValueOnce({ rows: [{ status: 'claimable', key: 'offer', withdrawKey: '' }] });
    expect(await readHomeAdminRequest('home', session)).toMatchObject({ status: 'claimable', key: 'offer', withdrawKey: '' });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('public.read_home_admin_request'), ['home', 'member', 3, 'on']);
    query.mockResolvedValueOnce({ rows: [{ changed: false }] });
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(false);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('public.claim_home_admin'), ['home', 'member', 3, 'form']);
});

it('returns a read-only assignment notice with both recovery switches off', async () => {
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'off');
    query.mockResolvedValueOnce({ rows: [{ status: 'assigned', key: 'assigned', withdrawKey: '' }] });
    expect(await readHomeAdminRequest('home', session)).toMatchObject({ status: 'assigned' });
    expect(await changeHomeAdminRequest('home', session, 'assigned', 'claim')).toBe(false);
    expect(query).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('legacy_admin_notice'), ['home', 'member', 3, 'notice']);
});

it('batches assignment notices without enabling claims and scopes dismissal to account and site', async () => {
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'off');
    query.mockResolvedValue({ rows: [{ site_id: 'one' }, { site_id: 'two' }] });
    const keys = await assignedHomeNotices(['one', 'two'], session);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.legacy_admin_notice'), [['one', 'two'], 'member', 3]);
    expect(keys.get('one')).toMatch(/^[a-f0-9]{32}$/);
    expect(keys.get('one')).not.toBe(keys.get('two'));
    const other = await assignedHomeNotices(['one', 'two'], { ...session, id: 'other' });
    expect(keys.get('one')).not.toBe(other.get('one'));
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'false');
    expect(await assignedHomeNotices(['one'], session)).toEqual(new Map());
    expect(query).toHaveBeenCalledTimes(2);
});
