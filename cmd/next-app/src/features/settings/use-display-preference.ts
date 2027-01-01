import { useState } from 'react';
import { checkAuthAfterFailure, isAuthRequiredForCurrentPath } from '@/lib/auth-required-client';

/** Keep focus on the enabled control while saving. Commit the selection only on success. */
export function useDisplayPreference<T extends string>(
    siteId: string,
    initial: T,
    field: 'displayMode' | 'rendererId',
    save: (data: FormData) => Promise<void>,
) {
    const [value, setValue] = useState(initial);
    const [pending, setPending] = useState(false);

    async function change(next: T) {
        if (pending) return;
        setPending(true);
        const data = new FormData();
        data.set('siteId', siteId);
        data.set(field, next);
        try {
            await save(data);
            setValue(next);
        } catch (error) {
            console.error('Failed to update display preference:', error);
            // Wait for the sign-in takeover before deciding whether to show a blocking alert.
            await checkAuthAfterFailure();
            if (!isAuthRequiredForCurrentPath()) alert('Failed to update settings. Please try again.');
        } finally {
            setPending(false);
        }
    }

    return [value, pending, change] as const;
}
