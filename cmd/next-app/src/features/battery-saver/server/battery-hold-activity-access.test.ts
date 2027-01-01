import { expect, it, vi } from 'vitest';
import { BatteryHoldActivityRepo } from './battery-hold-activity-repo';

const { query, shared } = vi.hoisted(() => ({ query: vi.fn(), shared: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query } }));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: shared }));

it.each([true, false])('requires current access at registration and delivery with sharing %s', async enabled => {
    shared.mockReturnValue(enabled);
    query.mockReset().mockResolvedValue({ rows: [] });
    const repo = new BatteryHoldActivityRepo();
    expect(await repo.userCanAccessSite('operator', 'home')).toBe(false);
    await repo.claimForDelivery({ owner: 'worker', environments: ['sandbox'], limit: 1 });
    expect(query).toHaveBeenCalledTimes(2);
    for (const [sql] of query.mock.calls) {
        expect(sql).toContain(enabled ? 'm.user_id = u.id' : 's.user_id = u.id');
        expect(sql).not.toContain('admin');
    }
});
