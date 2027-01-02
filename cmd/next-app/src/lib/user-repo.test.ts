import { UserVerification } from './user-verification';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock, logEventMock } = vi.hoisted(() => ({
    queryMock: vi.fn(),
    logEventMock: vi.fn(),
}));

vi.mock('./observability', async original => ({ ...await original<typeof import('./observability')>(), logEvent: logEventMock, flushLogEvents: vi.fn() }));

vi.mock('./db', () => ({
    pool: {
        query: queryMock
    }
}));

import { UserRepo } from './user-repo';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { TeslaAuthError } from './tesla-fleet-errors';
import { decryptToken, encryptToken, isEncryptedToken, tokenFingerprint } from './token-crypto';

describe('UserRepo admin ordering', () => {
    beforeEach(() => {
        queryMock.mockReset();
    });

    it('sorts users by last data import descending before activity status', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });

        const repo = new UserRepo();
        await repo.getAllUsers();

        expect(queryMock).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('ORDER BY last_data_import DESC NULLS LAST, u.is_active DESC')
        );
    });

    it('takes last data import from raw rows or day records, whichever is newer', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });

        await new UserRepo().getAllUsers();

        const [sql] = queryMock.mock.calls[0] as [string];
        expect(sql).toContain(`SELECT MAX(${latestStoredSampleSql('s.id')}) FROM "Site" s WHERE s.user_id = u.id`);
    });

    it('includes each member in admin site summaries after the cutover', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        try {
            queryMock.mockResolvedValueOnce({ rows: [{ id: 'owner' }, { id: 'invited' }] });
            queryMock.mockResolvedValueOnce({ rows: [
                { id: 'home', user_id: 'owner' },
                { id: 'home', user_id: 'invited' },
            ] });
            const users = await new UserRepo().getAllUsers();
            expect(users.map(user => user.sites.map(site => site.id))).toEqual([['home'], ['home']]);
            expect(queryMock.mock.calls[0][0]).toContain('"SiteMember" m');
            expect(queryMock.mock.calls[1][0]).toContain('JOIN "SiteMember" m ON m.site_id = s.id');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('preserves account and site ordering without borrowing unassigned sites or returning credentials', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 'b' }, { id: 'a' }, { id: 'empty' }] });
        queryMock.mockResolvedValueOnce({ rows: [
            { id: 'second', user_id: 'a' }, { id: 'shared', user_id: 'b' },
            { id: 'unassigned', user_id: null }, { id: 'first', user_id: 'a' },
        ] });
        const users = await new UserRepo().getAllUsers();
        expect(users.map(user => user.sites.map(site => site.id))).toEqual([['shared'], ['second', 'first'], []]);
        expect(queryMock.mock.calls[0][0]).not.toContain('u.access_token');
        expect(queryMock).toHaveBeenCalledTimes(2);
    });

    it('masks shared-site member emails after the cutover', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        try {
            queryMock.mockResolvedValueOnce({ rows: [
                { email: 'alex@example.com' },
                { email: 'sam@example.com' },
            ] });

            await expect(new UserRepo().getSiteMemberEmails('home')).resolves.toEqual([
                'a***@e***',
                's***@e***',
            ]);
            expect(queryMock).toHaveBeenCalledWith(
                expect.stringContaining('JOIN "SiteMember" m ON m.user_id = u.id'),
                ['home'],
            );
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('does not query member emails before the cutover', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'false');
        try {
            await expect(new UserRepo().getSiteMemberEmails('home')).resolves.toEqual([]);
            expect(queryMock).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('UserRepo email synchronization', () => {
    beforeEach(() => {
        queryMock.mockReset();
    });

    it('has no way to write User.email outside the confirmation flow', () => {
        expect('updateUserEmail' in new UserRepo()).toBe(false);
    });

    it('getByTeslaEmail queries user by lowercased tesla_email column', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 'user-123', tesla_email: 'test@example.com' }] });
        const repo = new UserRepo();
        const user = await repo.getByTeslaEmail('TEST@example.com');
        expect(user).toEqual({ id: 'user-123', tesla_email: 'test@example.com' });
        expect(queryMock).toHaveBeenCalledWith(
            'SELECT * FROM "User" WHERE LOWER(tesla_email) = LOWER($1) ORDER BY id LIMIT 1',
            ['TEST@example.com']
        );
    });

    it('getByConfirmedEmail only matches a verified email', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 'user-123', email: 'me@example.com' }] });
        const user = await new UserRepo().getByConfirmedEmail('ME@example.com');
        expect(user).toEqual({ id: 'user-123', email: 'me@example.com' });
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('LOWER(email) = LOWER($1) AND email_verified_at IS NOT NULL'),
            ['ME@example.com']
        );
    });
});

describe('Tesla system connection rollout', () => {
    beforeEach(() => { queryMock.mockReset(); });
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each([undefined, 'legacy', 'unexpected'])('does not query the mirror when configured as %s', async mode => {
        vi.stubEnv('SYSTEM_CONNECTION_READS', mode);
        queryMock.mockResolvedValue({ rows: [] });
        const repo = new UserRepo();
        await repo.getTokensForSite('s1');
        await repo.getTokensForSiteMember('s1', 'u1', true);
        for (const [sql] of queryMock.mock.calls) expect(sql).not.toContain('SystemConnection');
    });

    it('does not retry a cancelled comparison query', async () => {
        vi.stubEnv('SYSTEM_CONNECTION_READS', 'system');
        const cancelled = Object.assign(new Error('cancelled'), { code: '57014' });
        queryMock.mockRejectedValue(cancelled);
        await expect(new UserRepo().getTokensForSite('s1')).rejects.toBe(cancelled);
        expect(queryMock).toHaveBeenCalledTimes(1);
    });
});

describe('UserRepo class methods (folded from module functions)', () => {
    beforeEach(() => {
        queryMock.mockReset();
    });

    it('getTokens returns access + refresh tokens', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ access_token: 'a', refresh_token: 'r' }]
        });
        const repo = new UserRepo();
        const result = await repo.getTokens('u1');
        expect(result).toEqual({ access_token: 'a', refresh_token: 'r' });
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('SELECT access_token, refresh_token, fleet_api_base_url'),
            ['u1']
        );
    });

    it('getTokens decrypts encrypted tokens and passes legacy plaintext through', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ access_token: encryptToken('a', 'access_token', 'u1'), refresh_token: encryptToken('r', 'refresh_token', 'u1') }]
        });
        const repo = new UserRepo();
        expect(await repo.getTokens('u1')).toEqual({ access_token: 'a', refresh_token: 'r' });
        queryMock.mockResolvedValueOnce({ rows: [{ access_token: 'legacy-a', refresh_token: 'legacy-r' }] });
        expect(await repo.getTokens('u1')).toEqual({ access_token: 'legacy-a', refresh_token: 'legacy-r' });
    });

    it('getTokensForSite decrypts using the owning user id', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ access_token: encryptToken('a', 'access_token', 'u1'), refresh_token: encryptToken('r', 'refresh_token', 'u1'), user_id: 'u1' }]
        });
        const result = await new UserRepo().getTokensForSite('site-1');
        expect(result?.access_token).toBe('a');
        expect(result?.refresh_token).toBe('r');
    });

    it('getTokensForSiteMember decrypts using the pinned member id and returns null without a membership', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ access_token: encryptToken('a', 'access_token', 'u2'), refresh_token: encryptToken('r', 'refresh_token', 'u2'), tesla_energy_site_id: 'tesla-9' }]
        });
        const result = await new UserRepo().getTokensForSiteMember('site-1', 'u2');
        expect(result).toMatchObject({ access_token: 'a', refresh_token: 'r', tesla_energy_site_id: 'tesla-9' });
        queryMock.mockResolvedValueOnce({ rows: [] });
        expect(await new UserRepo().getTokensForSiteMember('site-1', 'u3')).toBeNull();
    });

    it('getById and getByTeslaEmail decrypt tokens on the row', async () => {
        const row = () => ({ id: 'u1', access_token: encryptToken('a', 'access_token', 'u1'), refresh_token: encryptToken('r', 'refresh_token', 'u1') });
        queryMock.mockResolvedValueOnce({ rows: [row()] }).mockResolvedValueOnce({ rows: [row()] });
        const repo = new UserRepo();
        expect((await repo.getById('u1'))?.refresh_token).toBe('r');
        expect((await repo.getByTeslaEmail('a@b.c'))?.access_token).toBe('a');
    });

    it('getTokensForSite joins User and Site', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ access_token: 'a', refresh_token: 'r', user_id: 'u1' }]
        });
        const repo = new UserRepo();
        const result = await repo.getTokensForSite('site-1');
        expect(result?.user_id).toBe('u1');
        expect(queryMock.mock.calls[0][0]).toContain('FROM "User" u');
        expect(queryMock.mock.calls[0][0]).toContain('JOIN "Site" s ON s.tesla_connection_user_id = u.id');
        expect(queryMock.mock.calls[0][0]).toContain('JOIN "SiteMember" m ON m.site_id = s.id AND m.user_id = u.id');
        expect(queryMock.mock.calls[0][1]).toEqual(['site-1']);
    });

    it('isActive returns true when is_active is true', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ is_active: true }] });
        const repo = new UserRepo();
        expect(await repo.isActive('u1')).toBe(true);
    });

    it('isActive returns false when no row found', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = new UserRepo();
        expect(await repo.isActive('missing')).toBe(false);
    });
});

describe('UserRepo new commands', () => {
    beforeEach(() => {
        queryMock.mockReset();
    });

    it('getById returns full user row', async () => {
        queryMock.mockResolvedValueOnce({
            rows: [{ id: 'u1', email: 'a@b.c', roles: ['admin'], is_active: true }]
        });
        const repo = new UserRepo();
        const result = await repo.getById('u1');
        expect(result?.email).toBe('a@b.c');
        expect(queryMock).toHaveBeenCalledWith(
            'SELECT * FROM "User" WHERE id = $1',
            ['u1']
        );
    });

    it('getById returns null when not found', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = new UserRepo();
        expect(await repo.getById('nope')).toBeNull();
    });

    it('upsertOnTeslaAuth issues INSERT ... ON CONFLICT', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = new UserRepo();
        const expiresAt = Date.now() + 3600_000;
        await repo.upsertOnTeslaAuth({
            userId: 'u1',
            teslaEmail: 'a@b.c',
            accessToken: 'at',
            refreshToken: 'rt',
            tokenExpiresAt: expiresAt,
            connectionClient: 'tesla:pwusage',
        });
        expect(queryMock.mock.calls[0][0]).toContain('INSERT INTO "User"');
        expect(queryMock.mock.calls[0][0]).toContain('ON CONFLICT (id) DO UPDATE');
        const params = queryMock.mock.calls[0][1];
        expect(queryMock.mock.calls[0][0]).toContain('refresh_token_fp');
        // A leftover unverified User.email (an old instance's write) is cleared on login.
        expect(queryMock.mock.calls[0][0]).toMatch(/email = CASE WHEN "User"\.email_verified_at IS NULL THEN NULL ELSE "User"\.email END/);
        expect(params.slice(0, 2)).toEqual(['u1', 'a@b.c']);
        expect(isEncryptedToken(params[2])).toBe(true);
        expect(isEncryptedToken(params[3])).toBe(true);
        expect(decryptToken(params[2], 'access_token', 'u1')).toBe('at');
        expect(decryptToken(params[3], 'refresh_token', 'u1')).toBe('rt');
        expect(params.slice(4, 6)).toEqual([expiresAt, null]);
        expect(params[6]).toBe(tokenFingerprint('rt'));
    });
});

describe('UserVerification.verifyUserStatus', () => {
    beforeEach(() => {
        queryMock.mockReset();
        queryMock.mockResolvedValueOnce({ rows: [{ auth_version: '100', auth_status: 'active', is_active: true }] });
        logEventMock.mockClear();
    });
    afterEach(() => { vi.restoreAllMocks(); });

    const UPDATE_STATUS_SQL = expect.stringContaining('WHERE id = $3 AND xmin::text = $4');

    it('excludes suspended owners from legacy site selection and verification writes', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'false');
        try {
            queryMock.mockResolvedValueOnce({ rows: [{ id: 'healthy' }] })
                .mockResolvedValueOnce({ rowCount: 1, rows: [] });
            await new UserVerification().verifyUserStatus({ id: 'u1' }, {
                createClient: async () => ({ getLiveStatus: async () => ({}) }) as never,
            });
            for (const index of [1, 2]) expect(queryMock.mock.calls[index][0].includes('access_suspended_at')).toBe(true);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('checks the member row and fences the status write to that membership', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        try {
            queryMock.mockResolvedValueOnce({ rows: [{ id: 'shared-home' }] })
                .mockResolvedValueOnce({ rowCount: 1, rows: [] });
            const result = await new UserVerification().verifyUserStatus({ id: 'u1' }, {
                createClient: async () => ({ getLiveStatus: async () => ({}) }) as never,
            });
            expect(result.status).toBe('active');
            expect(queryMock.mock.calls[1][0]).toContain('FROM "SiteMember" WHERE user_id = $1');
            expect(queryMock.mock.calls[2][0]).toContain('SELECT 1 FROM "SiteMember" WHERE site_id = $5 AND user_id = $3');
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('does not turn a connection-required response into account ineligibility', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 'site-1' }] }).mockResolvedValueOnce({ rowCount: 1, rows: [] });
        const result = await new UserVerification().verifyUserStatus({ id: 'u1' }, {
            createClient: async () => ({ getLiveStatus: async () => { throw new Error('Connection unavailable'); } }),
        });
        expect(result.status).toBe('error');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['error', true, 'u1', '100', 'site-1', expect.any(Number), 120_000]);
    });

    it('logs an interrupted verification when client construction fails without changing account status', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 'site-1' }] });
        const error = new Error('client construction failed');
        await expect(new UserVerification().verifyUserStatus({ id: 'u1' }, {
            createClient: async () => { throw error; },
        })).rejects.toBe(error);
        expect(queryMock).toHaveBeenCalledTimes(2);
        expect(logEventMock).toHaveBeenCalledWith('error', 'tesla.user-verification.failed', expect.objectContaining({
            siteId: 'site-1', phase: 'client-construction', reason: 'verification-interrupted', error,
        }));
        expect(logEventMock.mock.calls.some(call => call[1] === 'tesla.user-verification.completed')).toBe(false);
    });

    it('does not classify a failed status write as a Tesla failure or report a committed outcome', async () => {
        const error = Object.assign(new Error('database unavailable'), { code: '08006' });
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 'site-1' }] })
            .mockRejectedValueOnce(error);
        const client = { getLiveStatus: vi.fn().mockResolvedValue({ percentage_charged: 50 }) };
        await expect(new UserVerification().verifyUserStatus({ id: 'u1' }, {
            createClient: async () => client,
        })).rejects.toBe(error);
        expect(queryMock).toHaveBeenCalledTimes(3);
        expect(logEventMock).toHaveBeenCalledWith('error', 'tesla.user-verification.failed', expect.objectContaining({
            siteId: 'site-1', phase: 'status-write', error,
        }));
        expect(logEventMock.mock.calls.some(call => call[1] === 'tesla.user-verification.completed')).toBe(false);
    });

    it('keeps the user active when Tesla fails transiently', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 'site-1' }] }) // site lookup
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });                 // updateUserStatus
        const repo = new UserVerification();
        const client = { getLiveStatus: vi.fn().mockRejectedValue(new Error('Tesla API Error: 503 upstream unavailable')) };
        const result = await repo.verifyUserStatus({ id: 'u1' }, { createClient: async () => client as never });
        expect(result.status).toBe('error');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['error', true, 'u1', '100', 'site-1', expect.any(Number), 120_000]);
        expect(logEventMock).toHaveBeenCalledWith('warn', 'tesla.user-verification.completed', expect.objectContaining({
            outcome: 'error', reason: 'transient-failure', siteId: 'site-1',
        }));
    });

    it('records a Fleet access rejection without claiming refresh revocation', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 'site-1' }] })
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const repo = new UserVerification();
        const client = { getLiveStatus: vi.fn().mockRejectedValue(new TeslaAuthError('Tesla API Error: 401 invalid token', 401)) };
        const result = await repo.verifyUserStatus({ id: 'u1' }, { createClient: async () => client as never });
        expect(result.status).toBe('error');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['error', true, 'u1', '100', 'site-1', expect.any(Number), 120_000]);
    });

    it('marks the user active on success', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 'site-1' }] })
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const repo = new UserVerification();
        const client = { getLiveStatus: vi.fn().mockResolvedValue({ percentage_charged: 50 }) };
        const result = await repo.verifyUserStatus({ id: 'u1' }, { createClient: async () => client as never });
        expect(result.status).toBe('active');
        expect(client.getLiveStatus).toHaveBeenCalledWith('site-1');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['active', true, 'u1', '100', 'site-1', expect.any(Number), 120_000]);
    });

    it('marks no_token when the client factory finds no credentials', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 'site-1' }] })
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const repo = new UserVerification();
        const result = await repo.verifyUserStatus({ id: 'u1' }, { createClient: async () => null });
        expect(result.status).toBe('no_token');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['no_token', true, 'u1', '100', 'site-1', expect.any(Number), 120_000]);
    });

    it('marks no_sites when the user has no sites', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [] })  // site lookup: none
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const repo = new UserVerification();
        const result = await repo.verifyUserStatus({ id: 'u1' }, { createClient: async () => null });
        expect(result.status).toBe('no_sites');
        expect(queryMock).toHaveBeenCalledWith(UPDATE_STATUS_SQL, ['no_sites', true, 'u1', '100', null, expect.any(Number), 120_000]);
    });
});


describe('UserRepo Fleet API base URL', () => {
    const EU = 'https://fleet-api.prd.eu.vn.cloud.tesla.com';

    beforeEach(() => {
        queryMock.mockReset();
        queryMock.mockResolvedValue({ rows: [] });
    });

    it('stores an allowlisted host', async () => {
        await new UserRepo().setFleetApiBaseUrl('user-1', `${EU}/`);
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('SET fleet_api_base_url = $1'),
            [EU, 'user-1']
        );
    });

    it('never stores an unrecognized host', async () => {
        await new UserRepo().setFleetApiBaseUrl('user-1', 'https://evil.example.com');
        expect(queryMock).not.toHaveBeenCalled();
    });

    it('records the host on Tesla login, keeping the old one when unknown', async () => {
        const repo = new UserRepo();
        const base = { userId: 'u', teslaEmail: null, accessToken: 'a', refreshToken: 'r', tokenExpiresAt: 1, connectionClient: 'tesla:pwusage' as const };

        await repo.upsertOnTeslaAuth({ ...base, fleetApiBaseUrl: EU });
        await repo.upsertOnTeslaAuth({ ...base, fleetApiBaseUrl: 'https://evil.example.com' });

        expect(queryMock.mock.calls[0][0]).toContain('fleet_api_base_url = COALESCE(EXCLUDED.fleet_api_base_url, "User".fleet_api_base_url)');
        expect(queryMock.mock.calls[0][1][5]).toBe(EU);
        expect(queryMock.mock.calls[1][1][5]).toBeNull();
    });

    it('returns the stored host with tokens', async () => {
        const repo = new UserRepo();
        await repo.getTokens('u');
        await repo.getTokensForSite('s');
        expect(queryMock.mock.calls[0][0]).toContain('fleet_api_base_url');
        expect(queryMock.mock.calls[1][0]).toContain('u.fleet_api_base_url');
    });
});

describe('UserRepo.signOutEverywhere', () => {
    beforeEach(() => {
        queryMock.mockReset();
    });

    it('bumps session_version, expires account changes and disconnects apps in one statement', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ revoked_grants: 2 }] });
        const result = await new UserRepo().signOutEverywhere('user-1');

        expect(result).toEqual({ disconnectedApps: 2 });
        expect(queryMock).toHaveBeenCalledTimes(1);
        const [sql, params] = queryMock.mock.calls[0];
        expect(params).toEqual(['user-1']);
        expect(sql).toMatch(/session_version\s*=\s*session_version \+ 1/);
        expect(sql).toMatch(/UPDATE "EmailChallenge" SET expires_at/);
        expect(sql).toMatch(/UPDATE "WebAuthnChallenge" SET expires_at/);
        expect(sql).toMatch(/UPDATE "OAuthGrant"/);
        expect(sql).toMatch(/UPDATE "OAuthToken"/);
    });
});

describe('UserVerification.verifyAllUserStatuses', () => {
    beforeEach(() => { logEventMock.mockClear(); });
    afterEach(() => { vi.restoreAllMocks(); });

    const account = (id: string, over: Record<string, unknown> = {}) => ({
        // A Tesla account with a token unless a case says otherwise (email-only accounts are skipped).
        id, auth_status: 'active', is_active: true, tesla_refresh_state: 'ready', last_checked_at: null, sites: [], has_refresh_token: true, ...over,
    });

    it('leaves accounts that must reconnect or are inactive alone: no check, no events, no pause', async () => {
        const repo = new UserRepo();
        vi.spyOn(repo, 'getAllUsers').mockResolvedValue([
            account('revoked', { auth_status: 'revoked', tesla_refresh_state: 'reconnect_required' }),
            account('reconnect', { auth_status: 'active', tesla_refresh_state: 'reconnect_required' }),
            account('uncertain', { tesla_refresh_state: 'uncertain' }),
            account('inactive', { is_active: false }),
        ] as never);
        const verification = new UserVerification(repo);
        const verify = vi.spyOn(verification, 'verifyUserStatus');
        const started = Date.now();
        const summary = await verification.verifyAllUserStatuses();
        expect(Date.now() - started).toBeLessThan(150);
        expect(verify).not.toHaveBeenCalled();
        expect(summary).toEqual({ total: 4, skipped: 0, active: 0, inactive: 4, errors: 0, awaitingReconnect: 3 });
        expect(logEventMock.mock.calls.map(call => call[1])).toEqual(['tesla.user-verification.batch-started']);
    });

    it('still checks a stale active account and a troubled one that can be checked', async () => {
        const repo = new UserRepo();
        vi.spyOn(repo, 'getAllUsers').mockResolvedValue([
            account('stale'),
            account('no-token', { auth_status: 'no_token' }),
            account('fresh', { last_checked_at: new Date() }),
        ] as never);
        const verification = new UserVerification(repo);
        const verify = vi.spyOn(verification, 'verifyUserStatus')
            .mockResolvedValueOnce({ status: 'active' })
            .mockResolvedValueOnce({ status: 'no_token' });
        const summary = await verification.verifyAllUserStatuses();
        expect(verify.mock.calls.map(call => call[0].id)).toEqual(['stale', 'no-token']);
        expect(summary).toEqual({ total: 3, skipped: 1, active: 2, inactive: 1, errors: 0, awaitingReconnect: 0 });
    });
});
