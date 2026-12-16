// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    ] as const)('redirects after deleting an account with app %s', async (teslaApp, destination) => {
        const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
        render(<AccountDeleteForm teslaApp={teslaApp} />);
        fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
        fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Account' }));
        await waitFor(() => expect(replace).toHaveBeenCalledWith(destination));
    });
});
