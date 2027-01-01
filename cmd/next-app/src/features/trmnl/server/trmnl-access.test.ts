import { describe, expect, it, vi } from 'vitest';
import { TrmnlInstallationRepo } from './trmnl-installation-repo';

const mocks = vi.hoisted(() => ({ query: vi.fn(), getSite: vi.fn(), membership: true }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.getSite; } }));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: () => mocks.membership }));
vi.mock('@/lib/token-crypto', () => ({}));

describe('TRMNL display access', () => {
    it.each([true, false])('checks the original installer before loading home data (membership %s)', async membership => {
        mocks.membership = membership;
        mocks.query.mockResolvedValueOnce({ rows: [] });
        const result = await new TrmnlInstallationRepo().findByUuidWithSite('fixture');
        const sql = mocks.query.mock.lastCall![0] as string;
        expect(sql.includes('u.id = t.installed_by_user_id AND u.is_active = true')).toBe(true);
        expect(sql.includes(membership ? 'sm.site_id = t.site_id AND sm.user_id = u.id' : 's.user_id = u.id')).toBe(true);
        expect(result === undefined).toBe(true);
        expect(mocks.getSite.mock.calls.length).toBe(0);
    });
});
