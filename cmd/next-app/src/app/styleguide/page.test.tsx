import { describe, expect, it, vi } from 'vitest';
import { isUserAdmin } from '@/lib/auth-checks';
import StyleGuidePage from './page';

vi.mock('@/lib/auth-checks', () => ({ isUserAdmin: vi.fn() }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('not found'); } }));

describe('Style Guide direct access', () => {
    it('denies visitors without an admin session', async () => {
        vi.mocked(isUserAdmin).mockResolvedValue(false);
        await expect(StyleGuidePage()).rejects.toThrow('not found');
    });

    it('renders for an admin', async () => {
        vi.mocked(isUserAdmin).mockResolvedValue(true);
        expect(await StyleGuidePage()).toBeTruthy();
    });
});
