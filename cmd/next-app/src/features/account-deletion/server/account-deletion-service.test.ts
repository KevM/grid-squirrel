import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    currentUser: vi.fn(),
    invalidateCache: vi.fn(),
    repairConnection: vi.fn(),
    createClient: vi.fn(),
    createMemberClient: vi.fn(),
    restoreBattery: vi.fn(),
    getSitesForDeletion: vi.fn(),
    repoDelete: vi.fn(),
    logEvent: vi.fn(),
    sweep: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.currentUser }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        invalidateCache = mocks.invalidateCache;
        repairConnection = mocks.repairConnection;
    },
}));
vi.mock('@/features/battery-saver/server/battery-hold-repo', () => ({
    BatteryHoldRepo: class {},
}));
vi.mock('@/features/battery-saver/server/battery-hold-service', () => ({
    createSiteTeslaClient: mocks.createClient,
    restoreBattery: mocks.restoreBattery,
}));
vi.mock('@/lib/tesla-client-factory', () => ({
    createTeslaClientForSiteMember: mocks.createMemberClient,
}));
vi.mock('./account-deletion-repo', () => {
    class ActiveBatterySaverError extends Error {}
    return {
        ActiveBatterySaverError,
        AccountDeletionRepo: class {
            getSitesForDeletion = mocks.getSitesForDeletion;
            deleteAccount = mocks.repoDelete;
        },
    };
});
vi.mock('@/lib/history-archive/post-delete-sweep', () => ({ verifyAfterAccountDeletion: mocks.sweep }));
vi.mock('@/lib/observability', () => ({
    accountFingerprint: (userId: string) => `hash-of-${userId}`,
    logEvent: mocks.logEvent,
    observeRoute: (_path: string, handler: unknown) => handler,
}));

import { NextRequest } from 'next/server';
import { DELETE } from '@/app/api/user/route';
import { requestAccountDeletion } from '@/features/account-deletion/components/account-deletion-request';
import { ActiveBatterySaverError } from './account-deletion-repo';
import { deleteAccount, getAccountDeletionSites } from './account-deletion-service';

describe('account deletion service', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: null },
        ]);
        mocks.createClient.mockResolvedValue({ tesla: true });
        mocks.createMemberClient.mockResolvedValue(null);
        mocks.repoDelete.mockResolvedValue({ deletedSiteIds: ['site-1'], survivingSiteIds: [] });
        mocks.repairConnection.mockResolvedValue(null);
    });

    function submit(body: unknown = { confirm: 'DELETE' }) {
        return DELETE(new NextRequest('https://example.test/api/user', {
            method: 'DELETE', body: JSON.stringify(body),
        }));
    }

    it('rejects an expired session and an older whole-home request before any restore', async () => {
        mocks.currentUser.mockResolvedValueOnce(null).mockResolvedValue({ id: 'user-1' });
        expect((await submit()).status).toBe(401);
        expect((await submit({ confirm: 'DELETE', deleteSiteIds: ['shared'] })).status).toBe(400);
        expect(mocks.getSitesForDeletion.mock.calls.length).toBe(0);
        expect(mocks.restoreBattery.mock.calls.length).toBe(0);
        expect(mocks.repoDelete.mock.calls.length).toBe(0);
    });

    it('accepts an older empty selection and leaves a usable shared home running', async () => {
        mocks.currentUser.mockResolvedValue({ id: 'user-1' });
        mocks.getSitesForDeletion.mockResolvedValue([{
            id: 'shared', shared: true, hasOtherUsableMember: true, activeHoldOriginalReserve: 20,
        }]);
        mocks.repoDelete.mockResolvedValue({ deletedSiteIds: [], survivingSiteIds: ['shared'] });
        const response = await submit({ confirm: 'DELETE', deleteSiteIds: [] });
        expect(response.status).toBe(200);
        expect((await response.json()).archive === 'not_needed').toBe(true);
        expect(mocks.restoreBattery.mock.calls.length).toBe(0);
        expect(mocks.repairConnection.mock.calls.length).toBe(1);
        expect(mocks.sweep.mock.calls.length).toBe(0);
    });

    it.each([false, true])('keeps the session until confirmed recovery, shared=%s', async shared => {
        mocks.currentUser.mockResolvedValue({ id: 'user-1' });
        mocks.getSitesForDeletion.mockResolvedValue([{
            id: 'home', shared, hasOtherUsableMember: false, activeHoldOriginalReserve: 20,
        }]);
        mocks.restoreBattery.mockResolvedValueOnce({ status: 'error' }).mockResolvedValue({ status: 'ok' });
        mocks.repoDelete.mockResolvedValueOnce('awaiting_readback').mockResolvedValue({
            deletedSiteIds: shared ? [] : ['home'], survivingSiteIds: shared ? ['home'] : [],
        });

        for (const attempts of [0, 1]) {
            const response = await submit();
            expect(response.status).toBe(409);
            expect(response.headers.has('set-cookie')).toBe(false);
            expect((await response.json()).code === 'BATTERY_SAVER_PENDING').toBe(true);
            expect(mocks.repoDelete.mock.calls.length).toBe(attempts);
            expect(mocks.invalidateCache.mock.calls.length + mocks.sweep.mock.calls.length
                + mocks.repairConnection.mock.calls.length).toBe(0);
        }

        mocks.getSitesForDeletion.mockResolvedValue([{ id: 'home', shared, activeHoldOriginalReserve: null }]);
        let cleared = false;
        const result = await requestAccountDeletion(async (_url, init) => {
            const response = await submit(JSON.parse(String(init?.body)));
            cleared = response.cookies.get('site_auth')?.maxAge === 0;
            return response;
        });
        expect(cleared).toBe(true);
        expect(result.ok && result.archive).toBe(shared ? 'not_needed' : 'pending');
        expect(mocks.restoreBattery.mock.calls.length).toBe(2);
        expect(mocks.invalidateCache.mock.calls.length).toBe(1);
        expect(mocks.repairConnection.mock.calls.length).toBe(shared ? 1 : 0);
        expect(mocks.sweep.mock.calls.length).toBe(shared ? 0 : 1);
    });

    it('sweeps freed archive objects after the delete commits, not when nothing was deleted', async () => {
        await deleteAccount('user-1');
        expect(mocks.sweep).toHaveBeenCalledTimes(1);
        expect(mocks.sweep.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.repoDelete.mock.invocationCallOrder[0]);
        mocks.sweep.mockClear();
        mocks.repoDelete.mockResolvedValue({ deletedSiteIds: [], survivingSiteIds: ['site-1'] });
        await deleteAccount('user-1');
        expect(mocks.sweep).not.toHaveBeenCalled();
        expect(mocks.logEvent.mock.calls.at(-1)?.[2].archiveVerificationDueAt).toBeUndefined();
    });

    it('returns pending after a restore acknowledgement without confirmed readback', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([{ id: 'a', activeHoldOriginalReserve: 20, hasOtherUsableMember: false }]);
        mocks.restoreBattery.mockResolvedValue({ status: 'ok' });
        mocks.repoDelete.mockResolvedValue('awaiting_readback');
        expect((await deleteAccount('user-1')).status).toBe('battery_saver_pending');
        expect(mocks.sweep.mock.calls.length).toBe(0);
        expect(mocks.invalidateCache.mock.calls.length).toBe(0);
    });

    it('preserves committed success and continues independent cleanup after failures', async () => {
        mocks.repoDelete.mockResolvedValue({ deletedSiteIds: ['gone'], survivingSiteIds: ['first', 'second'] });
        mocks.repairConnection.mockRejectedValueOnce(new Error('repair'));
        mocks.invalidateCache.mockImplementationOnce(() => { throw new Error('cache'); });
        mocks.sweep.mockRejectedValueOnce(new Error('archive'));
        expect((await deleteAccount('user-1')).status).toBe('deleted');
        expect(mocks.repoDelete.mock.calls.length).toBe(1);
        expect(mocks.repairConnection.mock.calls.length).toBe(2);
        expect(mocks.invalidateCache.mock.calls.length).toBe(3);
        expect(mocks.sweep.mock.calls.length).toBe(1);
        expect(mocks.logEvent.mock.calls.filter(call => call[1] === 'user.account-deletion.cleanup-failed').length).toBe(3);
    });

    it('lists sites with members and Battery Saver state', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
            { id: 'site-2', name: 'Cabin', shared: true, hasOtherUsableMember: true, otherMembers: ['b@x.test'], activeHoldOriginalReserve: 30 },
        ]);
        await expect(getAccountDeletionSites('user-1')).resolves.toEqual([
            { id: 'site-1', name: 'Home', shared: false, otherMembers: [], batterySaverReserve: 20, restoredOnLeave: true },
            { id: 'site-2', name: 'Cabin', shared: true, otherMembers: ['b@x.test'], batterySaverReserve: 30, restoredOnLeave: false },
        ]);
        expect(mocks.getSitesForDeletion.mock.calls[0][1] === 'customer').toBe(true);
    });

    it('deletes without touching Tesla when Battery Saver is off', async () => {
        await expect(deleteAccount('user-1')).resolves.toEqual({
            status: 'deleted',
            sitesDeleted: 1,
            sitesRetained: 0,
        });
        expect(mocks.createClient).not.toHaveBeenCalled();
        expect(mocks.invalidateCache).toHaveBeenCalledWith('site-1');
    });

    it('skips Battery Saver restore and repairs connection when another usable member remains on a shared site', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-shared', name: 'Home', shared: true, hasOtherUsableMember: true, otherMembers: ['a@x.test'], activeHoldOriginalReserve: 20 },
        ]);
        mocks.repoDelete.mockResolvedValue({ deletedSiteIds: [], survivingSiteIds: ['site-shared'] });

        await expect(deleteAccount('user-1')).resolves.toEqual({
            status: 'deleted',
            sitesDeleted: 0,
            sitesRetained: 1,
        });
        expect(mocks.restoreBattery).not.toHaveBeenCalled();
        expect(mocks.repairConnection).toHaveBeenCalledWith('site-shared');
        expect(mocks.invalidateCache).toHaveBeenCalledWith('site-shared');
    });

    it('logs a fingerprint and site counts, never the raw user id', async () => {
        const now = Date.UTC(2026, 11, 20);
        vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            await deleteAccount('user-1');
        } finally {
            vi.restoreAllMocks();
        }
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'user.account-deletion.primary-removed', {
            accountId: 'hash-of-user-1',
            archiveVerificationDueAt: '2026-12-27T00:00:00.000Z',
            sitesDeleted: 1,
            sitesRetained: 0,
        });
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('"user-1"');
    });

    it('requires a live reserve check even for a hold hidden from the deletion preview', async () => {
        mocks.getSitesForDeletion.mockResolvedValueOnce([]).mockResolvedValueOnce([
            { id: 'hidden', hasOtherUsableMember: false, activeHoldOriginalReserve: 20 },
        ]);
        expect((await getAccountDeletionSites('user-1')).length).toBe(0);
        mocks.restoreBattery.mockResolvedValue({ status: 'reserve_changed', current: 50 });
        await deleteAccount('user-1');
        expect(mocks.restoreBattery.mock.calls[0]?.[0]?.accountDeletion === true).toBe(true);
    });

    it.each([['ok'], ['reserve_changed'], ['no_active_hold']])('deletes after a %s restore', async status => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
        ]);
        mocks.restoreBattery.mockResolvedValue({ status });
        await expect(deleteAccount('user-1')).resolves.toMatchObject({ status: 'deleted' });
        expect(mocks.restoreBattery).toHaveBeenCalledWith(expect.objectContaining({
            siteId: 'site-1',
            actorUserId: 'user-1',
            reason: 'manual',
            accountDeletion: true,
        }));
    });

    it('rejects legacy requests before reading homes or restoring a reserve', async () => {
        await expect(deleteAccount('user-1', ['site-shared'])).rejects.toThrow('Invalid deletion selection');
        expect(mocks.getSitesForDeletion).not.toHaveBeenCalled();
        expect(mocks.restoreBattery).not.toHaveBeenCalled();
        expect(mocks.repoDelete).not.toHaveBeenCalled();
    });

    it('restores with the departing member\'s own grant before the site connection', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
        ]);
        const memberClient = { member: true };
        mocks.createMemberClient.mockResolvedValue(memberClient);
        mocks.restoreBattery.mockResolvedValue({ status: 'ok' });
        await deleteAccount('user-1');
        expect(mocks.createMemberClient).toHaveBeenCalledWith('site-1', 'user-1');
        expect(mocks.createClient).not.toHaveBeenCalled();
        expect(mocks.restoreBattery).toHaveBeenCalledWith(expect.objectContaining({ client: memberClient }));
    });

    it('keeps the account when Tesla needs reconnecting', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
        ]);
        mocks.restoreBattery.mockResolvedValue({ status: 'needs_reauth' });
        await expect(deleteAccount('user-1')).resolves.toEqual({ status: 'needs_reconnect' });
        expect(mocks.repoDelete).not.toHaveBeenCalled();
    });

    it('keeps the account when no Tesla client can be built', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
        ]);
        mocks.createClient.mockResolvedValue(null);
        await expect(deleteAccount('user-1')).resolves.toEqual({ status: 'needs_reconnect' });
        expect(mocks.repoDelete).not.toHaveBeenCalled();
    });

    it('keeps the account when the restore cannot be confirmed', async () => {
        mocks.getSitesForDeletion.mockResolvedValue([
            { id: 'site-1', name: 'Home', shared: false, hasOtherUsableMember: false, otherMembers: [], activeHoldOriginalReserve: 20 },
        ]);
        mocks.restoreBattery.mockResolvedValue({ status: 'error', message: 'uncertain' });
        await expect(deleteAccount('user-1')).resolves.toEqual({ status: 'battery_saver_pending' });
        expect(mocks.repoDelete).not.toHaveBeenCalled();
    });

    it('reports a session that started during deletion', async () => {
        mocks.repoDelete.mockRejectedValue(new ActiveBatterySaverError());
        await expect(deleteAccount('user-1')).resolves.toEqual({ status: 'battery_saver_pending' });
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'user.account-deletion.blocked',
            expect.objectContaining({ escalateWithinBusinessDays: 1, reason: 'battery_saver_started' }));
        expect(mocks.sweep).not.toHaveBeenCalled();
    });

    it('rethrows database failures', async () => {
        mocks.repoDelete.mockRejectedValue(new Error('connection lost'));
        await expect(deleteAccount('user-1')).rejects.toThrow('connection lost');
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'user.account-deletion.failed', expect.anything());
    });
});
