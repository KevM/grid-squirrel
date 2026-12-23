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
