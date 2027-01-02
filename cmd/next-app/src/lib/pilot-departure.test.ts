import { POST } from '@/app/api/site/[id]/battery-hold/route';
import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { DELETE } from '@/app/api/user/route';
import { requestAccountDeletion } from '@/features/account-deletion/components/account-deletion-request';

const mocks = vi.hoisted(() => ({
    commandClient: vi.fn(), overview: vi.fn(), remove: vi.fn(), repair: vi.fn(), verifyArchive: vi.fn(),
    membership: vi.fn(), memberClient: vi.fn(), connectionClient: vi.fn(),
    candidates: vi.fn(), attempt: vi.fn(), restored: vi.fn(), release: vi.fn(),
    active: vi.fn(), command: vi.fn(), read: vi.fn(),
}));
vi.mock('./auth-checks', () => ({ verifySiteAccess: async () => true, getCurrentUser: async () => ({ id: 'fern' }) }));
vi.mock('./observability', () => ({
    observeRoute: (_path: string, handler: unknown) => handler,
    accountFingerprint: () => 'fictional', logEvent: vi.fn(),
}));
vi.mock('@/features/account-deletion/server/account-deletion-repo', () => ({
    ActiveBatterySaverError: class extends Error {},
    AccountDeletionRepo: class {
        getSitesForDeletion = mocks.overview;
        deleteAccount = mocks.remove;
    },
}));
vi.mock('./site-repo', () => ({
    SiteRepo: class {
        repairConnection = mocks.repair;
        invalidateCache = vi.fn();
    },
}));
vi.mock('./history-archive/post-delete-sweep', () => ({ verifyAfterAccountDeletion: mocks.verifyArchive }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: mocks.membership }));
vi.mock('./tesla-client-factory', () => ({
    createMemberCommandClient: mocks.commandClient,
    createTeslaClientForSiteMember: mocks.memberClient, createTeslaClientForSite: mocks.connectionClient,
}));
vi.mock('./tesla-fleet-errors', () => ({ TeslaAuthError: class extends Error {}, isTeslaAuthError: () => false }));
vi.mock('@/features/battery-saver/server/battery-hold-activity-repo', () => ({ reconcileBatteryHoldActivities: vi.fn() }));
vi.mock('@/features/battery-saver/server/battery-hold-repo', () => ({
    START_LEASE_MS: 60000,
    BatteryHoldRepo: class {
        getActiveHold = mocks.active;
        claimHold = async () => true;
        ownsHold = async () => true;
        releaseHold = mocks.release;
        getRestoreCandidates = mocks.candidates;
        recordRestoreAttempt = mocks.attempt;
        markRestored = mocks.restored;
        markCancelled = async () => true;
        clearCommandsDenied = vi.fn();
    },
}));

const home = { id: 'grove', shared: true, activeHoldOriginalReserve: 25, hasOtherUsableMember: false };
const hold = { id: 17, created_at: new Date(0), original_reserve: 25, target_reserve: 80 };
const retained = { deletedSiteIds: [], survivingSiteIds: ['grove'] };
const endpoint = 'https://example.test/api/user';
const legacy = (deleteSiteIds: string[]) => DELETE(new NextRequest(endpoint, {
    method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE', deleteSiteIds }),
}));
const current = () => requestAccountDeletion(async (_url, init) => DELETE(new NextRequest(endpoint, {
    method: init?.method, headers: init?.headers, body: init?.body,
})));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.membership.mockReturnValue(true);
    mocks.overview.mockResolvedValue([home]);
    mocks.active.mockResolvedValue(hold);
    mocks.candidates.mockResolvedValue(['fern']);
    mocks.memberClient.mockResolvedValue({ setBackupReserve: mocks.command, getEnergySiteInfo: mocks.read });
    mocks.read.mockResolvedValue({ backup_reserve_percent: hold.target_reserve });
    mocks.attempt.mockResolvedValue(true);
    mocks.release.mockResolvedValue(undefined);
    mocks.command.mockResolvedValue(undefined);
    mocks.restored.mockResolvedValue(true);
    mocks.remove.mockResolvedValue(retained);
});

it('rejects a legacy whole-home selection before attempting restoration or removal', async () => {
    expect((await legacy(['grove'])).status).toBe(400);
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(mocks.command).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
});

it('retains an active shared home with another usable member and verifies archive removal only for the sole home', async () => {
    mocks.overview.mockResolvedValue([
        { ...home, hasOtherUsableMember: true },
        { ...home, id: 'pond', shared: false, activeHoldOriginalReserve: null },
    ]);
    mocks.remove.mockResolvedValue({ ...retained, deletedSiteIds: ['pond'] });
    expect(await current()).toEqual({ ok: true, archive: 'pending' });
    expect(mocks.memberClient).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledWith('fern');
    expect(mocks.repair).toHaveBeenCalledWith('grove');
    expect(mocks.verifyArchive).toHaveBeenCalledExactlyOnceWith(['pond']);
});

it('leaves a manually changed reserve untouched when deleting an account', async () => {
    mocks.read.mockResolvedValue({ backup_reserve_percent: 45 });
    expect((await current()).ok).toBe(true);
    expect(mocks.read.mock.calls.length).toBe(1);
    expect(mocks.command.mock.calls.length).toBe(0);
    expect(mocks.attempt.mock.calls.length).toBe(0);
});

it('keeps deletion pending after restore until readback clears, including a legacy retry', async () => {
    mocks.remove.mockResolvedValueOnce('awaiting_readback');
    const response = await legacy([]);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('BATTERY_SAVER_PENDING');
    expect(mocks.candidates).toHaveBeenCalledWith(17, 'fern');
    expect(mocks.memberClient).toHaveBeenLastCalledWith('grove', 'fern');
    expect(mocks.connectionClient).not.toHaveBeenCalled();
    expect(mocks.command).toHaveBeenCalledWith('grove', 25);
    expect(mocks.read.mock.invocationCallOrder[0]).toBeLessThan(mocks.attempt.mock.invocationCallOrder[0]);
    expect(mocks.attempt.mock.invocationCallOrder[0]).toBeLessThan(mocks.command.mock.invocationCallOrder[0]);
    expect(mocks.restored.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]);
    expect(mocks.repair).not.toHaveBeenCalled();
    mocks.overview.mockResolvedValue([{ ...home, activeHoldOriginalReserve: null }]);
    expect((await legacy([])).status).toBe(200);
    expect(mocks.command).toHaveBeenCalledTimes(1);
    expect(mocks.repair).toHaveBeenCalledWith('grove');
    expect(mocks.verifyArchive).not.toHaveBeenCalled();
});

it('reconciles an uncertain command after membership rollback without issuing a second write', async () => {
    mocks.command.mockRejectedValueOnce(new Error('timeout'));
    expect((await legacy([])).status).toBe(409);
    expect(mocks.remove).not.toHaveBeenCalled();
    mocks.membership.mockReturnValue(false);
    mocks.active.mockResolvedValue({ ...hold, restore_attempted_at: new Date() });
    mocks.read.mockResolvedValueOnce({ backup_reserve_percent: 80 }).mockResolvedValueOnce({ backup_reserve_percent: 25 });
    expect((await legacy([])).status).toBe(409);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(await current()).toEqual({ ok: true, archive: 'not_needed' });
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(mocks.command).toHaveBeenCalledTimes(1);
    expect(mocks.candidates).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledTimes(3);
});

it('does not use the connection to command a shared home without eligible candidates', async () => {
    mocks.memberClient.mockResolvedValue(null);
    mocks.connectionClient.mockResolvedValue({ setBackupReserve: mocks.command, getEnergySiteInfo: mocks.read });
    mocks.candidates.mockResolvedValue([]);
    const response = await legacy([]);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('TESLA_CONNECTION_REQUIRED');
    expect(mocks.command).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
});

it.each([true, false])('separates member start authority from hold recovery with membership=%s', async enabled => {
    mocks.membership.mockReturnValue(enabled);
    mocks.commandClient.mockResolvedValue(null);
    const connectionWrite = vi.fn().mockResolvedValue(undefined);
    mocks.connectionClient.mockResolvedValue({ setBackupReserve: connectionWrite });
    mocks.candidates.mockResolvedValue(['ash']);
    const act = (action: string) => POST(new NextRequest('https://example.test/api/site/grove/battery-hold', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
    }), { params: Promise.resolve({ id: 'grove' }) });

    expect((await act('park')).status).toBe(409);
    expect(mocks.commandClient).toHaveBeenCalledExactlyOnceWith('grove', 'fern');
    expect(mocks.connectionClient).not.toHaveBeenCalled();
    expect(mocks.memberClient).not.toHaveBeenCalled();

    expect((await act('restore')).status).toBe(200);
    if (enabled) {
        expect(mocks.candidates).toHaveBeenCalledWith(17, 'fern');
        expect(mocks.memberClient).toHaveBeenCalledExactlyOnceWith('grove', 'ash');
        expect(connectionWrite).not.toHaveBeenCalled();
        expect(mocks.command).toHaveBeenCalledExactlyOnceWith('grove', 25);
    } else {
        expect(mocks.memberClient).not.toHaveBeenCalled();
        expect(connectionWrite).toHaveBeenCalledExactlyOnceWith('grove', 25);
    }
});
