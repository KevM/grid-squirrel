// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HomeAdminRequestCard } from './HomeAdminRequestCard';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
const props = { siteId: 'a/b', name: 'Maple House', settings: false };
const withdrawKey = 'b'.repeat(64);
const key = 'a'.repeat(64);
const dismissKey = 'd'.repeat(32);
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('keeps the prompt optional and reachable from Settings', () => {
    const request = { key, withdrawKey, dismissKey, status: 'available' as const };
    const view = render(<HomeAdminRequestCard {...props} request={request} />);
    fireEvent.click(screen.getByText('Not now'));
    expect(screen.queryByText('Confirm your home')).toBeNull();
    view.rerender(<HomeAdminRequestCard {...props} settings request={request} />);
    expect(screen.getByText('Review responsibilities')).toBeTruthy();
});

it('requires both choices and submits only this Home and form', async () => {
    const post = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal('fetch', post);
    render(<HomeAdminRequestCard {...props} request={{ key, withdrawKey, dismissKey, status: 'available' }} />);
    fireEvent.click(screen.getByText('Review responsibilities'));
    const checks = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checks.map(c => [c.required, c.checked])).toEqual([[true,false],[true,false]]);
    fireEvent.click(checks[0]);
    fireEvent.click(screen.getByText('Request review'));
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(checks[1]);
    fireEvent.click(screen.getByText('Request review'));
    expect(await screen.findByText('Home admin review requested')).toBeTruthy();
    expect(post.mock.calls[0][0]).toBe('/api/site/a%2Fb/home-admin-request');
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ key, action: 'accept', accepted: true, authorized: true });
    expect(refresh).toHaveBeenCalledOnce();
});

it('keeps withdrawal available when the server rejects a stale change', async () => {
    const post = vi.fn().mockResolvedValueOnce({ status: 409 }).mockResolvedValueOnce({ status: 204 });
    vi.stubGlobal('fetch', post);
    render(<HomeAdminRequestCard {...props} request={{ key, withdrawKey, dismissKey, status: 'pending' }} />);
    fireEvent.click(screen.getByText('Withdraw request'));
    expect((await screen.findByRole('alert')).textContent).toContain('Reload');
    fireEvent.click(screen.getByText('Withdraw request'));
    expect(await screen.findByText('Request withdrawn')).toBeTruthy();
    expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({ key: withdrawKey, action: 'withdraw' });
});

it.each([false, true])('shows withdrawal alone during a hold (settings %s)', async settings => {
    const post = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal('fetch', post);
    render(<HomeAdminRequestCard {...props} settings={settings} request={{ key, withdrawKey, dismissKey, status: 'held' }} />);
    expect(screen.getByText('Home admin review on hold')).toBeTruthy();
    expect(screen.queryByText('Review responsibilities')).toBeNull();
    fireEvent.click(screen.getByText('Withdraw request'));
    expect(await screen.findByText('Request withdrawn')).toBeTruthy();
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ key: withdrawKey, action: 'withdraw' });
});

it('requires explicit consent for a reviewed single Home and confirms the grant', async () => {
    const post = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal('fetch', post);
    render(<HomeAdminRequestCard {...props} request={{ key, withdrawKey, dismissKey, status: 'claimable' }} />);
    const claim = screen.getByText('Become home admin');
    const checks = screen.getAllByRole('checkbox');
    fireEvent.click(checks[0]);
    fireEvent.click(claim);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(checks[1]);
    fireEvent.click(claim);
    expect(await screen.findByText('Home admin')).toBeTruthy();
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ key, action: 'claim', accepted: true, authorized: true });
    expect(screen.queryByText('Withdraw request')).toBeNull();
});

it.each(['approved', 'declined'] as const)('persists dismissal for %s status across browser sessions', status => {
    const request = { key, withdrawKey, dismissKey, status };
    const first = render(<HomeAdminRequestCard {...props} request={request} />);
    fireEvent.click(screen.getByText('Dismiss'));
    expect(screen.queryByText('Dismiss')).toBeNull();
    first.unmount();

    sessionStorage.clear();
    render(<HomeAdminRequestCard {...props} request={request} />);
    expect(screen.queryByText('Dismiss')).toBeNull();
});

it('keeps dismissal after dismissing an immediate claim confirmation and isolates accounts on a shared browser', async () => {
    const post = vi.fn().mockResolvedValue({ status: 204 });
    vi.stubGlobal('fetch', post);
    const first = render(<HomeAdminRequestCard {...props} request={{ key, withdrawKey, dismissKey, status: 'claimable' }} />);
    const checks = screen.getAllByRole('checkbox');
    fireEvent.click(checks[0]);
    fireEvent.click(checks[1]);
    fireEvent.click(screen.getByText('Become home admin'));
    expect(await screen.findByText('Home admin')).toBeTruthy();

    // User clicks Dismiss while request.status is still 'claimable' (before router.refresh() completes).
    fireEvent.click(screen.getByText('Dismiss'));
    expect(screen.queryByText('Home admin')).toBeNull();
    first.unmount();

    // Server refresh mounts a new card with status='approved' and a different form key, even after session reset.
    sessionStorage.clear();
    const refreshedKey = 'c'.repeat(64);
    const second = render(<HomeAdminRequestCard {...props} request={{ key: refreshedKey, withdrawKey, dismissKey, status: 'approved' }} />);
    expect(screen.queryByText('Home admin')).toBeNull();
    second.unmount();

    // Another account on the same site and browser still sees its own approval banner.
    render(<HomeAdminRequestCard {...props} request={{ key: refreshedKey, withdrawKey, dismissKey: 'e'.repeat(32), status: 'approved' }} />);
    expect(screen.getByText('Home admin')).toBeTruthy();
});

it('informs migrated admins without asking for a decision or sending a request', () => {
    const post = vi.fn();
    vi.stubGlobal('fetch', post);
    const request = { status: 'assigned' as const, key, withdrawKey: '', dismissKey };
    const view = render(<HomeAdminRequestCard {...props} request={request} />);
    expect(screen.getByText(/You’re the home admin for Maple House/)).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByText('Dismiss'));
    view.unmount();
    sessionStorage.clear();
    const next = render(<HomeAdminRequestCard {...props} request={request} />);
    expect(screen.queryByText('Dismiss')).toBeNull();
    next.rerender(<HomeAdminRequestCard {...props} request={request} settings />);
    expect(screen.getByText(/You’re the home admin for Maple House/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
});
