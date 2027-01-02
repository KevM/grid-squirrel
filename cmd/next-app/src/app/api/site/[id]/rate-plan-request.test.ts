import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { readRatePlanWrite } from './rate-plan-request';

const auth = vi.hoisted(() => ({ getCurrentUser: vi.fn(), verifySiteAccess: vi.fn() }));
vi.mock('@/lib/auth-checks', () => auth);
vi.mock('@/lib/observability', () => ({ setLogContext: vi.fn() }));

const context = { params: Promise.resolve({ id: 'site' }) };
function request(origin: string) {
  return new NextRequest('https://example.org/api/site/site/tariffs/selection', {
    method: 'POST', headers: { origin }, body: '{',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.getCurrentUser.mockResolvedValue({ id: 'member' });
});

it('rejects another origin before looking up the member or parsing the body', async () => {
  const req = request('https://other.example.org');
  expect((await readRatePlanWrite(req, context)).response?.status).toBe(403);
  expect(auth.getCurrentUser).not.toHaveBeenCalled();
  expect(req.bodyUsed).toBe(false);
});

it('checks write access before reporting malformed JSON', async () => {
  auth.verifySiteAccess.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const req = request('https://example.org');
  expect((await readRatePlanWrite(req, context)).response?.status).toBe(401);
  expect(auth.verifySiteAccess).toHaveBeenCalledWith('site');
  expect(req.bodyUsed).toBe(false);
  expect((await readRatePlanWrite(req, context)).response?.status).toBe(400);
});
