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
