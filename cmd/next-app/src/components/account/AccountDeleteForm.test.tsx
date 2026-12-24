// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountDeleteForm } from './AccountDeleteForm';

describe('AccountDeleteForm', () => {
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it.each([401, 409, 'offline'])('keeps deletion unconfirmed after %s until a fresh successful attempt', async failure => {
        const request = vi.fn();
        if (typeof failure === 'string') request.mockRejectedValueOnce(new TypeError());
        else request.mockResolvedValueOnce(new Response(null, { status: failure }));
        request.mockResolvedValueOnce(Response.json({ ok: true, primary: 'removed', archive: 'not_needed' }));
        vi.stubGlobal('fetch', request);
        render(<AccountDeleteForm />);
        const submit = screen.getByRole('button', { name: 'Permanently Delete Account' });
        expect(screen.getByRole('link', { name: 'Cancel' }).getAttribute('href')).toBe('/account-delete/cancel');
        expect(submit.getAttribute('aria-disabled')).toBe('true');
        fireEvent.click(submit);
        expect(request).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
        fireEvent.click(submit);
        await screen.findByText('Check your deletion request');
        expect(screen.queryByText(/primary records were removed/)).toBeNull();
        expect(request).toHaveBeenCalledTimes(1);
        fireEvent.click(submit);
        await screen.findByText(/primary records were removed/);
        expect(request).toHaveBeenCalledTimes(2);
        expect(screen.queryByText(/Archive removal still needs verification/)).toBeNull();
    });

    it.each([
        ['tesla:gridsquirrel', '/account-delete/done?app=tesla%3Agridsquirrel'],
        [undefined, '/account-delete/done'],
    ] as const)('confirms primary removal after deleting an account with app %s', async (teslaApp, destination) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
            ok: true, primary: 'removed', archive: 'pending',
        })));
        render(<AccountDeleteForm teslaApp={teslaApp} />);
        fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
        fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Account' }));
        expect((await screen.findByRole('status')).textContent).toContain('primary records were removed');
        expect(screen.getByText(/Archive removal still needs verification/)).toBeTruthy();
        expect(screen.getByRole('link').getAttribute('href')).toBe(destination);
    });
});
