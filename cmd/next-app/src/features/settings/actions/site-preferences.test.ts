import { beforeEach, expect, it, vi } from 'vitest';
import { updateBillingStartDay, updateSankeyRenderer, updateTimezoneDisplayMode } from './site-preferences';

const { verify, write, invalidate } = vi.hoisted(() => ({
    verify: vi.fn(), write: vi.fn(), invalidate: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verify }));
vi.mock('next/cache', () => ({ revalidatePath: invalidate }));
vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        updateSiteBillingDay = write;
        updateSiteTimezoneDisplayMode = write;
        updateSiteSankeyRenderer = write;
    },
}));

beforeEach(() => vi.clearAllMocks());

const cases = [
    { field: 'billingStartDay', value: '12', expected: 12, save: updateBillingStartDay },
    { field: 'displayMode', value: 'BROWSER', expected: 'BROWSER', save: updateTimezoneDisplayMode },
    { field: 'rendererId', value: 'direct', expected: 'direct', save: updateSankeyRenderer },
];

it.each(cases)('authorizes each $field write and revalidates only after success', async ({ field, value, expected, save }) => {
    const data = new FormData();
    data.set('siteId', 'home');
    data.set(field, value);
    verify.mockResolvedValueOnce(false).mockResolvedValue(true);
    await expect(save(data)).rejects.toThrow('Unauthorized');
    expect(write).not.toHaveBeenCalled();
    write.mockRejectedValueOnce(new Error('offline'));
    await expect(save(data)).rejects.toThrow('offline');
    expect(invalidate).not.toHaveBeenCalled();
    await save(data);
    expect(verify.mock.calls).toEqual([['home'], ['home'], ['home']]);
    expect(write).toHaveBeenLastCalledWith('home', expected);
    expect(invalidate.mock.calls.flat()).toEqual([
        '/site/home/settings', '/site/home', ...(field === 'rendererId' ? ['/site/home/live'] : []),
    ]);
});

it.each(cases)('rejects invalid $field values before writing', async ({ field, save }) => {
    const data = new FormData();
    data.set('siteId', 'home');
    data.set(field, 'invalid');
    await expect(save(data)).rejects.toThrow('Invalid');
    expect(write).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
});
