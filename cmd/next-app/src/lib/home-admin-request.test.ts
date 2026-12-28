import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changeHomeAdminRequest, readHomeAdminRequest } from './home-admin-request';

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

it('uses the self-service form and atomic decision without an operator offer', async () => {
    const form = { status: 'claimable', key: 'form', withdrawKey: '' };
    query.mockResolvedValueOnce({ rows: [form] }).mockResolvedValueOnce({ rows: [{ changed: true }] });
    expect(await readHomeAdminRequest('home', session)).toEqual(form);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.self_service_home_admin'), ['home', 'member', 3]);
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.accept_home_admin'), ['home', 'member', 3, 'form']);
});

it('keeps shared Homes out of self-service and preserves withdrawal for stale requests', async () => {
    const status = (status: string) => ({ rows: [{ status, key: 'key', withdrawKey: 'withdraw' }] });
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(status('available'));
    expect(await readHomeAdminRequest('home', session)).toBeNull();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(status('stale'));
    expect(await readHomeAdminRequest('home', session)).toEqual(status('held').rows[0]);
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'on');
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(status('available'));
    expect(await readHomeAdminRequest('home', session)).toEqual(status('available').rows[0]);
});

it('keeps preapproval mode separate and fails closed on rollback', async () => {
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'on');
    expect(await readHomeAdminRequest('home', session)).toBeNull();
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(false);
    expect(query).not.toHaveBeenCalled();
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'on');
    query.mockResolvedValueOnce({ rows: [{ changed: false }] });
    expect(await changeHomeAdminRequest('home', session, 'form', 'claim')).toBe(false);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('public.claim_home_admin'), expect.any(Array));
});
