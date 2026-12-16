// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeslaDisconnect } from './TeslaDisconnect';

const refresh = vi.fn();
const request = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

beforeEach(() => { vi.stubGlobal('fetch', request); });
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
});

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const revokeUrl = 'https://example.com/revoke';

describe('TeslaDisconnect', () => {
    it('asks before posting and allows cancellation', () => {
        render(<TeslaDisconnect revokeUrl={revokeUrl} />);
        click('Disconnect');
        expect(screen.getByText('Disconnect Tesla? Grid Squirrel stops updating your homes. Your history and settings stay, and reconnecting picks up where you left off.')).toBeTruthy();
        click('Cancel');
        expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
        expect(request).not.toHaveBeenCalled();
    });

    it.each([204, 409])('posts once and preserves the revoke link after refresh for %i', async status => {
        request.mockResolvedValue({ status });
        const { rerender } = render(<TeslaDisconnect revokeUrl={revokeUrl} />);
        click('Disconnect');
        click('Disconnect Tesla');
        click('Disconnect Tesla');
        expect(request).toHaveBeenCalledExactlyOnceWith('/api/account/tesla/disconnect', { method: 'POST' });
        await screen.findByText('Tesla disconnected.');
        expect(refresh).toHaveBeenCalledOnce();
        rerender(<TeslaDisconnect revokeUrl={null} connected={false} />);
        expect(screen.getByRole('link', { name: "Also remove Grid Squirrel's access in your Tesla account" }).getAttribute('href')).toBe(revokeUrl);
    });

    it.each(['server', 'network'])('allows retry after a %s failure and omits a missing revoke link', async failure => {
        if (failure === 'server') request.mockResolvedValueOnce({ status: 500 });
        else request.mockRejectedValueOnce(new Error('offline'));
        request.mockResolvedValueOnce({ status: 204 });
        render(<TeslaDisconnect revokeUrl={null} />);
        click('Disconnect');
        click('Disconnect Tesla');
        expect((await screen.findByRole('alert')).textContent).toBe("We couldn't disconnect Tesla. Try again.");
        expect(refresh).not.toHaveBeenCalled();
        click('Disconnect Tesla');
        await screen.findByText('Tesla disconnected.');
        expect(screen.queryByRole('link')).toBeNull();
    });
});
