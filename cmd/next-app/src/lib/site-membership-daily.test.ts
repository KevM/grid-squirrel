import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    query: vi.fn(),
    client: vi.fn(),
    sync: vi.fn(),
    logEvent: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: h.query } }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => true }));
vi.mock('./tesla-client-factory', () => ({ createTeslaClientForUser: h.client }));
vi.mock('./site-membership-service', () => ({ SiteMembershipService: class { syncLogin = h.sync; } }));
vi.mock('./importer', () => ({ Importer: class {} }));
vi.mock('./site-repo', () => ({ SiteRepo: class { purgeOrphanedSites = async () => []; } }));
vi.mock('./observability', async (importOriginal) => ({
    ...await importOriginal<typeof import('./observability')>(), logEvent: h.logEvent,
}));

vi.mock('./history-archive/bucket-guard', () => ({ isDevDatabase: async () => true }));
import { reconcileDueMemberships, reconcilePreviewSignIn } from './site-membership-daily';
import { TeslaApiError } from './tesla-fleet-errors';
import { accountFingerprint } from './observability';

const farFuture = () => Date.now() + 10 * 60_000;
const warnings = () => h.logEvent.mock.calls.filter(call => call[1] === 'site.member.reconcile-failed').map(call => call[2]);

describe('reconcileDueMemberships failure logging', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        h.query.mockImplementation(async (sql: string) => (
            sql.includes('FROM "User"') && sql.includes('memberships_checked_at') ? { rows: [{ id: 'user-1' }] } : { rows: [] }
        ));
    });

    it('checks a connected sign-in immediately without the scheduled cutoff', async () => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        try {
            h.query.mockResolvedValueOnce({ rows: [{ id: 'user-1' }] });
            h.client.mockResolvedValue({ getProducts: vi.fn().mockResolvedValue([]) });
            h.sync.mockResolvedValue([]);
            await reconcilePreviewSignIn('user-1');
            expect(h.query).toHaveBeenCalledWith(expect.not.stringContaining('memberships_checked_at'), ['user-1']);
            expect(h.sync).toHaveBeenCalledWith('user-1', [], expect.any(Date));
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each(['client', 'products'])('bounds slow %s reads without applying late results', async stage => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.useFakeTimers();
        try {
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            h.query.mockResolvedValueOnce({ rows: [{ id: 'user-1' }] });
            h.client.mockImplementationOnce(async () => {
                if (stage === 'client') await gate;
                return { getProducts: async () => {
                    if (stage === 'products') await gate;
                    return [];
                } };
            });
            const done = vi.fn();
            const pending = reconcilePreviewSignIn('user-1').then(done);
            await vi.advanceTimersByTimeAsync(3000);
            const bounded = done.mock.calls.length;
            release();
            await pending;
            await vi.advanceTimersByTimeAsync(0);
            expect(bounded).toBe(1);
            expect(h.sync).not.toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
            vi.unstubAllEnvs();
        }
    });

    it('checks connected Preview members without any stale or orphan cleanup', async () => {
        h.client.mockResolvedValue({ getProducts: vi.fn().mockResolvedValue([]) });
        h.sync.mockResolvedValue([]);
        const result = await reconcileDueMemberships(farFuture(), 'preview');
        expect(result).toEqual({ checked: 1, failed: 0, deadRemoved: 0, orphanedPurged: 0 });
        expect(h.query).toHaveBeenCalledWith(expect.stringContaining('NULLIF(u.refresh_token'));
        expect(h.query).toHaveBeenCalledTimes(2);
        expect(h.client).toHaveBeenCalledWith('user-1');
        expect(h.sync).toHaveBeenCalledOnce();
    });

    it('records the Tesla status and the failing step, never the message', async () => {
        h.client.mockResolvedValue({
            getProducts: vi.fn().mockRejectedValue(new TeslaApiError('Tesla API Error: 404 body with refresh_token=secret', 404)),
        });

        const result = await reconcileDueMemberships(farFuture());

        expect(result.failed).toBe(1);
        expect(h.sync).not.toHaveBeenCalled();
        expect(warnings()).toEqual([{
            accountId: accountFingerprint('user-1'), phase: 'products', errorName: 'TeslaApiError', errorStatus: 404,
        }]);
        expect(JSON.stringify(warnings())).not.toContain('secret');
    });

    it('names the membership writes when Tesla listed products but the sync failed', async () => {
        h.client.mockResolvedValue({ getProducts: vi.fn().mockResolvedValue([]) });
        h.sync.mockRejectedValue(new Error('Site membership changed during login'));

        await reconcileDueMemberships(farFuture());

        expect(warnings()).toEqual([{ accountId: accountFingerprint('user-1'), phase: 'sync', errorName: 'Error' }]);
    });
});
