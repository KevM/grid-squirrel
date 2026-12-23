import { afterEach, expect, it, vi } from 'vitest';
import { TrmnlService } from './trmnl-service';

vi.mock('./trmnl-installation-repo', () => ({ TrmnlInstallationRepo: class {} }));
afterEach(() => { vi.unstubAllGlobals(); });

it('retains only HTTP status on failed exchange', async () => {
    const response = new Response('private-fixture', { status: 503 });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    const service = new TrmnlService();
    const failure = await service.exchangeCodeForToken('', '', '').then(() => null, (error: unknown) => error);
    expect(failure instanceof Error && 'status' in failure && failure.status === 503
        && !failure.message.includes('private-fixture')).toBe(true);
    expect(response.bodyUsed).toBe(false);
});

it('exchanges the code without a follow-up account lookup', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ access_token: 'opaque' }));
    vi.stubGlobal('fetch', request);
    await new TrmnlService().exchangeCodeForToken('code', 'client', 'secret');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('https://trmnl.com/oauth/token', expect.objectContaining({ method: 'POST' }));
});
