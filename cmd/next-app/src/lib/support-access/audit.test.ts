import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changeControl, readControls } from '@/lib/emergency-controls';
import { recordSupportAccess, supportHistory, type SupportAccessEvent } from './audit';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), send: vi.fn(), log: vi.fn(), membership: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/email/send-email', () => ({ sendEmail: mocks.send }));
vi.mock('@/lib/observability', () => ({ logEvent: mocks.log }));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: mocks.membership }));

const start: SupportAccessEvent = {
    customerId: 'customer', siteId: 'home', adminId: 'operator', grantId: 'grant',
    reason: 'Check the chart', occurredAt: new Date('2026-12-01T00:00:00Z'),
    action: 'started', categories: [],
};
const failure = 'Could not record support access';
beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue({ rowCount: 1, rows: [] });
    mocks.membership.mockReturnValue(true);
});

describe('support transparency', () => {
    it('persists the scoped attempt before mailing only the verified customer, then confirms', async () => {
        mocks.query.mockResolvedValueOnce({ rows: [{ email: 'person@example.invalid' }] });
        mocks.send.mockResolvedValue({ status: 'sent' });
        await recordSupportAccess(start);
        const sql = mocks.query.mock.calls[0][0];
        expect(mocks.send).toHaveBeenCalledTimes(1);
        expect(sql).toContain('WHERE u.id = $1');
        expect(mocks.query.mock.calls[0][1][0]).toBe(start.customerId);
        expect(sql).toContain('u.email_verified_at IS NOT NULL');
        expect(sql).toContain('m.site_id = s.id AND m.user_id = $1');
        expect(sql).toContain('g.id::text = $3');
        expect(sql).toContain('g.revoked_at IS NULL AND NOT g.started');
        expect(sql).toContain('g.expires_at > clock_timestamp()');
        expect(sql).toContain('NOT a.notified');
        expect(mocks.query.mock.invocationCallOrder[0]).toBeLessThan(mocks.send.mock.invocationCallOrder[0]);
        expect(mocks.send.mock.invocationCallOrder[0]).toBeLessThan(mocks.query.mock.invocationCallOrder[1]);
        const message = mocks.send.mock.calls[0][0];
        expect(message.to === 'person@example.invalid').toBe(true);
        expect(message.category).toBe('support_access');
        expect(message.text.includes(start.reason)).toBe(false);
        expect(message.html.includes(start.adminId)).toBe(false);
        expect(mocks.query.mock.calls[1][0]).toContain('SET notified = true');
    });

    it.each(['failed', 'suppressed', 'quota_exceeded', 'threw'])('fails closed on %s', async status => {
        mocks.query.mockResolvedValueOnce({ rows: [{ email: 'person@example.invalid' }] });
        if (status === 'threw') mocks.send.mockRejectedValue(new Error('synthetic'));
        else mocks.send.mockResolvedValue({ status });
        await expect(recordSupportAccess(start)).rejects.toThrow(failure);
        expect(mocks.query).toHaveBeenCalledTimes(1);
        expect(mocks.log).toHaveBeenCalledWith('error', 'support.audit.failed', { action: 'started' });
    });

    it('never sends on missing recipient or storage failure', async () => {
        await expect(recordSupportAccess(start)).rejects.toThrow(failure);
        mocks.query.mockRejectedValueOnce(new Error('synthetic'));
        await expect(recordSupportAccess(start)).rejects.toThrow(failure);
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('rejects a lost confirmation', async () => {
        mocks.query.mockResolvedValueOnce({ rows: [{ email: 'person@example.invalid' }] })
            .mockResolvedValueOnce({ rowCount: 0 });
        mocks.send.mockResolvedValue({ status: 'sent' });
        await expect(recordSupportAccess(start)).rejects.toThrow(failure);
    });

    it.each(['viewed', 'ended'] as const)('rejects unmatched %s and never emails', async action => {
        mocks.query.mockResolvedValueOnce({ rowCount: 0 });
        await expect(recordSupportAccess({ ...start, action, categories: ['Energy'] })).rejects.toThrow(failure);
        const [sql, args] = mocks.query.mock.calls[0];
        expect(sql).toContain('customer_id = $1 AND site_id = $2 AND grant_id = $3 AND admin_id = $4 AND reason = $5');
        expect(args.slice(0, 4)).toEqual(['customer', 'home', 'grant', 'operator']);
        expect(sql).toContain(action === 'viewed' ? 'ended_at IS NULL' : 'COALESCE(ended_at,');
        expect(sql).toContain("interval '24 hours'");
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('requires categories and a confirmed session for views', async () => {
        await expect(recordSupportAccess({ ...start, action: 'viewed' })).rejects.toThrow(failure);
        await recordSupportAccess({ ...start, action: 'viewed', categories: ['Energy', ' Energy '] });
        const [sql, args] = mocks.query.mock.calls[0];
        expect(sql).toContain('AND notified');
        expect(sql).toContain('clock_timestamp()');
        expect(args[5]).toEqual(['Energy']);
    });

    it.each([true, false])('separates personal history from operations, membership flag %s', async enabled => {
        mocks.membership.mockReturnValue(enabled);
        await supportHistory('customer');
        const [sql, args] = mocks.query.mock.calls[0];
        expect(args).toEqual(['customer']);
        expect(sql).toContain('g.started IS DISTINCT FROM false');
        expect(sql).toContain('a.customer_id = $1 AND a.notified');
        expect(sql).toContain(enabled ? 'm.site_id = s.id AND m.user_id = $1' : 's.user_id = $1');
        expect(sql).toContain('v.grant_id = a.grant_id');
        expect(sql).not.toMatch(/EmergencyControl|admin_id/);
        expect(sql).toContain('COALESCE(a.ended_at, g.revoked_at,');
        expect(sql).toContain('LEFT JOIN "SupportAccessGrant" g ON g.id::text = a.grant_id');
        expect(mocks.send).not.toHaveBeenCalled();
    });
});

it('keeps platform pauses on the operational audit path without household mail', async () => {
    mocks.query.mockResolvedValueOnce({ rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ revision: 2, starts_paused: true }] })
        .mockResolvedValueOnce({ rows: [] });
    expect(await changeControl('starts_paused', true, 1, 'operator')).toBe(true);
    await readControls();
    const statements = mocks.query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toContain('pwusage.operator');
    expect(statements[2]).toContain('"EmergencyControlAudit"');
    expect(statements.some(sql => sql.includes('SupportAccess'))).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
});
