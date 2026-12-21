import { beforeEach, expect, it, vi } from 'vitest';
import { POST, DELETE, GET as list } from '@/app/api/site/[id]/support-access/route';
import { GET } from '@/app/api/admin/support-access/[grantId]/route';
import { reconcileGrantEnds } from './support-access/grants';
import { supportHistory } from './support-access/audit';

const { query, sendEmail, session, membership } = vi.hoisted(() => ({
    query: vi.fn(), sendEmail: vi.fn(), session: { id: 'fern' }, membership: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query } }));
vi.mock('./email/send-email', () => ({ sendEmail }));
vi.mock('./observability', () => ({ logEvent: vi.fn() }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: membership }));
vi.mock('./auth-checks', () => ({
    getCurrentUser: async () => session,
    verifySiteAccess: async (id: string) => id === 'grove' && ['fern', 'ash'].includes(session.id),
    isUserAdmin: async () => session.id === 'elm',
}));

const grant = {
    siteId: 'grove', customerId: 'fern', adminId: 'elm', reason: 'Missing day',
    grantId: '00000000-0000-4000-8000-000000000035', createdAt: new Date('2026-12-01T12:00Z'),
    expiresAt: new Date('2026-12-02T12:00Z'), endedAt: new Date('2026-12-01T13:00Z'),
};
const ctx = { params: Promise.resolve({ id: grant.siteId }) };
const request = (method: string, body: object) => new Request('https://example.test/', {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const start = () => POST(request('POST', {
    adminId: grant.adminId, reason: grant.reason, category: 'history_status',
}), ctx);
const read = () => GET(new Request('https://example.test/'), {
    params: Promise.resolve({ grantId: grant.grantId }),
});
const recipient = 'fern@example.test';
const found = { rows: [grant], rowCount: 1 };
const missing = { rows: [], rowCount: 0 };

beforeEach(() => {
    vi.resetAllMocks();
    session.id = grant.customerId;
    membership.mockReturnValue(true);
    query.mockResolvedValue(missing);
    sendEmail.mockResolvedValue({ status: 'sent' });
});

it('requires confirmed customer notification before activation and audits only the scoped view', async () => {
    query.mockResolvedValueOnce(found).mockResolvedValueOnce({ rows: [{ email: recipient }] })
        .mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 1 });
    expect((await start()).status).toBe(201);
    expect(query.mock.calls[1][0]).toContain('INSERT INTO "SupportAccessAudit"');
    expect(query.mock.calls[1][1]).toEqual(['fern', 'grove', grant.grantId, 'elm', grant.reason, grant.createdAt]);
    expect(query.mock.invocationCallOrder[1]).toBeLessThan(sendEmail.mock.invocationCallOrder[0]);
    expect(sendEmail.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[2]);
    expect(query.mock.calls[2][0]).toContain('SET notified = true');
    expect(query.mock.calls[3][0]).toContain('SET started = true');
    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({
        to: recipient, category: 'support_access', idempotencyKey: `support-start/${grant.grantId}`,
    }));

    session.id = 'elm';
    expect((await DELETE(request('DELETE', { grantId: grant.grantId }), ctx)).status).toBe(403);
    query.mockResolvedValueOnce(found).mockResolvedValueOnce({ rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ latestDayStatus: 'complete' }] });
    expect(await (await read()).json()).toEqual({ latestDayStatus: 'complete' });
    expect(query.mock.calls[5][0]).toContain('INSERT INTO "SupportAccessView"');
    expect(query.mock.calls[5][0]).toContain('clock_timestamp()');
    expect(query.mock.calls[5][1][5]).toEqual(['history_status']);
    expect(query.mock.calls[6][1]).toEqual([grant.grantId, 'elm']);
    expect(query.mock.calls[6][0]).toContain('g.revoked_at IS NULL');
    expect(query.mock.calls[6][0]).toContain('g.expires_at > clock_timestamp()');
    expect(sendEmail).toHaveBeenCalledTimes(1);
});

it.each(['suppressed', 'failed', 'quota_exceeded', 'sent'])('discards an unconfirmed start after %s delivery', async status => {
    sendEmail.mockResolvedValue({ status });
    query.mockResolvedValueOnce(found).mockResolvedValueOnce({ rows: [{ email: recipient }] });
    // Even provider acceptance is insufficient when the confirmation update affects zero rows.
    expect((await start()).status).toBe(503);
    expect(query.mock.calls.at(-1)?.[0]).toContain('DELETE FROM "SupportAccessGrant"');
    expect(query.mock.calls.some(([sql]) => sql.includes('SET started = true'))).toBe(false);
});

it('lets a second member revoke, then retries failed end auditing without a second notice', async () => {
    session.id = 'ash';
    query.mockResolvedValueOnce(found).mockRejectedValueOnce(new Error('offline'));
    expect((await DELETE(request('DELETE', { grantId: grant.grantId }), ctx)).status).toBe(204);
    expect(query.mock.calls[0][0]).toContain('SET revoked_at');
    const params = query.mock.calls[0][1];
    expect(params.length === 3 && params[0] === grant.siteId && params[1] === grant.grantId && params[2] === session.id).toBe(true);
    session.id = 'elm';
    expect((await read()).status).toBe(404);
    query.mockResolvedValueOnce(found).mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 1 });
    await reconcileGrantEnds();
    expect(query.mock.calls[4][0]).toContain('SET end_attempted_at');
    expect(query.mock.calls[5][1]).toEqual(query.mock.calls[1][1]);
    expect(query.mock.calls[5][1][5]).toEqual(grant.endedAt);
    expect(query.mock.calls[6][0]).toContain('SET end_recorded = true');
    expect(sendEmail).not.toHaveBeenCalled();
});

it.each([true, false])('uses matching recipient and history permissions with membership=%s', async enabled => {
    membership.mockReturnValue(enabled);
    query.mockResolvedValueOnce(found);
    expect((await start()).status).toBe(503);
    expect(sendEmail).not.toHaveBeenCalled();
    await supportHistory('fern');
    for (const [sql, args] of [query.mock.calls[1], query.mock.calls[3]]) {
        expect(args[0]).toBe('fern');
        expect(sql).toContain(enabled ? 'm.site_id = s.id AND m.user_id = $1' : 's.user_id = $1');
    }
});

it('withholds history if authorization disappears during the view audit', async () => {
    session.id = 'elm';
    query.mockResolvedValueOnce(found).mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce(missing);
    expect((await read()).status).toBe(404);
    expect(query.mock.calls[1][0]).toContain('INSERT INTO "SupportAccessView"');
    expect(query.mock.calls[2][0]).toContain('FROM "EnergyDayArchive"');
    expect(query.mock.calls[2][0]).toContain('g.admin_id = $2');
    expect(query.mock.calls[2][0]).toContain('g.revoked_at IS NULL');
    expect(sendEmail).not.toHaveBeenCalled();
});

it('shares only active grant details with other members and keeps history personal', async () => {
    const url = 'https://example.test/';
    session.id = 'elm';
    expect((await list(new Request(url), ctx)).status).toBe(403);
    session.id = 'ash';
    expect((await list(new Request(url, { headers: { Origin: 'https://other.test' } }), ctx)).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
    const { grantId, expiresAt } = grant;
    query.mockResolvedValueOnce({ rows: [{ grantId, expiresAt }] });
    const response = await list(new Request(url), ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(Object.keys((await response.json())[0]).sort()).toEqual(['expiresAt', 'grantId']);
    expect(query.mock.calls[0][0].split('FROM')[0]).not.toMatch(/admin_id|customer_id|reason|\*/);
    const params = query.mock.calls[0][1];
    expect(params.length === 2 && params[0] === grant.siteId && params[1] === session.id).toBe(true);
    expect((await supportHistory('ash')).length).toBe(0);
    expect(query.mock.calls[1][0]).toContain('a.customer_id = $1');
    expect(query.mock.calls[1][1]).toEqual(['ash']);
});
