import { afterEach, expect, it, vi } from 'vitest';
import { TeslaClient } from './tesla-client';
import type { TeslaClientConfig } from './tesla-fleet-transport';
import { reconcilePreviewSignIn } from './site-membership-daily';

const h = vi.hoisted(() => ({ client: vi.fn(), suspend: vi.fn(), commit: vi.fn() }));
vi.mock('./db', () => ({ pool: { query: async () => ({ rows: [{ id: 'login' }] }) } }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => true }));
vi.mock('./history-archive/bucket-guard', () => ({ isDevDatabase: async () => true }));
vi.mock('./tesla-client-factory', () => ({ createTeslaClientForUser: h.client }));
vi.mock('./importer', () => ({ Importer: class {} }));
vi.mock('./site-repo', () => ({ SiteRepo: class { suspendMember = h.suspend; } }));
vi.mock('./site-membership-join-repo', () => ({
    SiteMembershipJoinRepo: class {
        membersForUser = async () => [{ site_id: 'omitted', tesla_energy_site_id: '10' }];
        isPendingErasureId = async () => false;
        membersForHardware = async () => [{
            user_id: 'other', site_id: 'shared', tesla_energy_site_id: '20', is_active: true, refresh_token: 'fake',
        }];
        commitDecision = h.commit;
    },
}));

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

it.each(['credentials', 'rate limit', 'replacement', 'replacement rate limit'])('shares the sign-in deadline with another member’s %s', async stage => {
    vi.useFakeTimers();
    vi.stubEnv('VERCEL_ENV', 'preview');
    const deadlineMs = Date.now() + 3000;
    const fetchMock = vi.spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
    const omittedByOwner = stage.startsWith('replacement');
    if (omittedByOwner) {
        fetchMock.mockResolvedValueOnce(Response.json({ response: [{ energy_site_id: 30 }] }));
        if (stage === 'replacement') fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    }
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.client.mockResolvedValueOnce({
        getProducts: async () => [{ energy_site_id: 99 }],
        getEnergySiteInfo: async () => {
            await new Promise(resolve => setTimeout(resolve, 1000));
            return { id: 'hardware' };
        },
    }).mockImplementationOnce(async (_id: string, options: Partial<TeslaClientConfig>) => {
        if (stage === 'credentials') await gate;
        return new TeslaClient({ ...options, accessToken: 'fake' });
    });
    const done = vi.fn();
    const pending = reconcilePreviewSignIn('login').then(done);
    await vi.advanceTimersByTimeAsync(3000);
    release();
    expect(done).toHaveBeenCalledOnce();
    await pending;
    await vi.advanceTimersByTimeAsync(60000);
    expect(h.client).toHaveBeenCalledWith('other', { deadlineMs, rateLimit: 'surface' });
    expect(fetchMock).toHaveBeenCalledTimes(stage === 'credentials' ? 0 : omittedByOwner ? 2 : 1);
    expect(h.suspend).toHaveBeenCalledWith('omitted', 'login', '10', expect.any(Date));
    // A successful list proves the old alias is missing. Suspend it while replacement
    // verification is uncertain, but never suspend an owner whose list did not arrive.
    if (omittedByOwner) expect(h.suspend).toHaveBeenCalledWith('shared', 'other', '20', expect.any(Date));
    expect(h.suspend).toHaveBeenCalledTimes(omittedByOwner ? 2 : 1);
    expect(h.commit).not.toHaveBeenCalled();
});
