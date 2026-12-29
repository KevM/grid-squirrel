// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getAuthorizedSites, getCurrentUser } from '@/lib/auth-checks';
import RecoverDisplay from './page';

vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: vi.fn(), getAuthorizedSites: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw new Error(url); } }));

afterEach(() => {
    cleanup();
    vi.resetAllMocks();
});

it('requires a session even when the guide is opened directly', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    await expect(RecoverDisplay()).rejects.toThrow('/continue?to=%2Ftrmnl%2Frecover');
    expect(getAuthorizedSites).not.toHaveBeenCalled();
});

it('returns to recovery after Tesla and withholds installation until a home is available', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'viewer' });
    vi.mocked(getAuthorizedSites).mockResolvedValue([]);
    render(await RecoverDisplay());
    expect(screen.getByRole('link', { name: 'Reconnect Tesla' }).getAttribute('href'))
        .toBe('/login?callback=%2Ftrmnl%2Frecover');
    expect(screen.queryByRole('link', { name: /Install Grid Squirrel/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'get help' })).toBeTruthy();
});

it('lets installers check eligible homes before starting a fresh provider install', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: 'viewer' });
    vi.mocked(getAuthorizedSites).mockResolvedValue([{ id: 'one', name: 'Lake' }, { id: 'two', name: 'Hill' }]);
    render(await RecoverDisplay());
    expect(getAuthorizedSites).toHaveBeenCalledWith();
    expect(screen.getAllByRole('link', { name: /Connections/ })).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Lake/ }).getAttribute('href')).toBe('/site/one?view=settings&section=connections');
    expect(screen.getByRole('link', { name: /Install Grid Squirrel/ }).getAttribute('href'))
        .toBe('https://trmnl.com/plugin_settings/new?keyname=grid_squirrel_for_powerwall');
});
