import { beforeEach, expect, it, vi } from 'vitest';
import { GET as view } from '@/app/api/admin/support-access/[grantId]/route';
import { POST, DELETE } from '@/app/api/site/[id]/support-access/route';
import { listGrants, reconcileGrantEnds } from './grants';

const { query, audit, member, admin } = vi.hoisted(() => ({
    query: vi.fn(), audit: vi.fn(), member: vi.fn(), admin: vi.fn(),
}));
vi.mock('../db', () => ({ pool: { query } }));
vi.mock('./audit', () => ({ recordSupportAccess: audit }));
vi.mock('../auth-checks', () => ({
    getCurrentUser: async () => ({ id: admin() ? 'operator' : 'customer' }),
    verifySiteAccess: member, isUserAdmin: admin,
}));

const grantId = '00000000-0000-4000-8000-000000000001';
const grant = { grantId, siteId: 'home', customerId: 'customer', adminId: 'operator',
    reason: 'Missing history', createdAt: new Date(0), expiresAt: new Date(86400000) };
const ctx = { params: Promise.resolve({ id: 'home' }) };
const request = (body: object, method = 'POST') => new Request('https://example.test/', {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const consent = { adminId: 'operator', category: 'history_status', reason: grant.reason };
const read = () => view(new Request('https://example.test/'), { params: Promise.resolve({ grantId }) });
beforeEach(() => {
    vi.resetAllMocks();
    member.mockReturnValue(true);
    admin.mockReturnValue(false);
    query.mockResolvedValue({ rows: [], rowCount: 0 });
});

it('lists only grants with an eligible administrator and customer', async () => {
    await listGrants('home', 'customer');
    expect(query.mock.calls[0][0].split('FROM')[0]).not.toMatch(/admin_id|customer_id|reason|\*/);
    expect(query.mock.calls[0][0]).toContain('ANY(a.roles)');
    expect(query.mock.calls[0][0]).toContain('c.is_active');
});

it('continues end reconciliation after an audit failure and reports partial failure', async () => {
    query.mockResolvedValueOnce({ rows: [grant, { ...grant, grantId: 'second' }] });
    audit.mockRejectedValueOnce(new Error());
    await expect(reconcileGrantEnds()).rejects.toThrow();
    expect(audit).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[3][1][0]).toBe('second');
    expect(query.mock.calls[3][0]).toContain('end_recorded = true');
});

it('requires membership, explicit scope and a distinct administrator', async () => {
    member.mockReturnValueOnce(false);
    expect((await POST(request(consent), ctx)).status).toBe(403);
    expect((await POST(request({ ...consent, category: 'controls' }), ctx)).status).toBe(400);
    expect((await POST(request({ ...consent, adminId: 'customer' }), ctx)).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
});

it('activates only after a successful start audit', async () => {
    query.mockResolvedValueOnce({ rows: [grant] }).mockResolvedValueOnce({ rowCount: 1 });
    expect((await POST(request(consent), ctx)).status).toBe(201);
    expect(query.mock.calls[0][1]).toEqual(['home', 'customer', 'operator', grant.reason]);
    expect(audit.mock.calls[0][0].action).toBe('started');
    expect(audit.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[1]);
    expect(query.mock.calls[1][0]).toContain('SET started = true');
});

it('cleans up only pending grants if activation throws after notification', async () => {
    query.mockResolvedValueOnce({ rows: [grant] }).mockRejectedValueOnce(new Error());
    expect((await POST(request(consent), ctx)).status).toBe(503);
    expect(query.mock.calls[2]?.[0]).toContain('DELETE FROM "SupportAccessGrant" WHERE id = $1 AND NOT started');
    expect(query.mock.calls[2]?.[1][0]).toBe(grant.grantId);
});

it('fails closed when start or view auditing fails', async () => {
    query.mockResolvedValueOnce({ rows: [grant] });
    audit.mockRejectedValue(new Error());
    expect((await POST(request(consent), ctx)).status).toBe(503);
    expect(query.mock.calls[1][0]).toContain('DELETE');
    admin.mockReturnValue(true);
    query.mockResolvedValueOnce({ rows: [grant] });
    expect((await read()).status).toBe(503);
    expect(query).toHaveBeenCalledTimes(3);
});

it('requires a current admin and rechecks scope and expiry after auditing', async () => {
    expect((await read()).status).toBe(403);
    admin.mockReturnValue(true);
    expect((await read()).status).toBe(404);
    expect(audit).not.toHaveBeenCalled();
    query.mockResolvedValueOnce({ rows: [grant] });
    expect((await read()).status).toBe(404);
    for (const [sql, args] of query.mock.calls) {
        expect(args).toEqual([grantId, 'operator']);
        expect(sql).toContain('g.admin_id = $2');
        expect(sql).toContain('g.revoked_at IS NULL');
        expect(sql).toContain('g.expires_at > clock_timestamp()');
        expect(sql).toContain('ANY(a.roles)');
    }
});

it('returns only archive status and disallows caching', async () => {
    admin.mockReturnValue(true);
    query.mockResolvedValueOnce({ rows: [grant] }).mockResolvedValueOnce({ rows: [{ latestDayStatus: 'open' }] });
    const response = await read();
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ latestDayStatus: 'open' });
    expect(audit.mock.calls[0][0].categories).toEqual(['history_status']);
});

it('revokes first and retries failed end audits with the original end time', async () => {
    const ended = { ...grant, endedAt: new Date(1000) };
    query.mockResolvedValueOnce({ rows: [ended] }).mockResolvedValueOnce({ rows: [ended] });
    audit.mockRejectedValueOnce(new Error());
    expect((await DELETE(request({ grantId }, 'DELETE'), ctx)).status).toBe(204);
    expect(query.mock.calls[0][0]).toContain('SET revoked_at');
    expect(query.mock.calls[0][1]).toEqual(['home', grantId, 'customer']);
    await reconcileGrantEnds();
    expect(audit.mock.calls[1][0].occurredAt).toEqual(ended.endedAt);
    expect(query.mock.calls[3][0]).toContain('end_recorded = true');
});

it('discards a pending grant if eligibility changes during notification', async () => {
    query.mockResolvedValueOnce({ rows: [grant] }).mockResolvedValueOnce({ rowCount: 0 });
    expect((await POST(request(consent), ctx)).status).toBe(403);
    expect(query.mock.calls[2][0]).toContain('DELETE FROM "SupportAccessGrant" WHERE id = $1 AND NOT started');
    expect(query.mock.calls[2][1][0]).toBe(grantId);
});
