import { afterEach, expect, it, vi } from 'vitest';
import * as trmnlOps from './trmnl-service';

vi.mock('./trmnl-installation-repo', () => ({  }));
afterEach(() => { vi.unstubAllGlobals(); });

it('retains only HTTP status on failed exchange', async () => {
    const response = new Response('private-fixture', { status: 503 });
    vi.stubGlobal('fetch', vi.fn(async () => response));
    const service = trmnlOps;
    const failure = await service.exchangeCodeForToken('invalid').then(() => null, (error: unknown) => error);
    expect(failure instanceof Error && 'status' in failure && failure.status === 503
        && !failure.message.includes('private-fixture')).toBe(true);
    expect(response.bodyUsed).toBe(false);
});

it('sends only the form-encoded installation code without a follow-up lookup', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ access_token: 'opaque' }));
    vi.stubGlobal('fetch', request);
    await trmnlOps.exchangeCodeForToken('a+b/c=d&x');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('https://trmnl.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'code=a%2Bb%2Fc%3Dd%26x'
    });
});
