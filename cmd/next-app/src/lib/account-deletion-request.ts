export const ACCOUNT_DELETE_CONFIRMATION = 'DELETE';

export type AccountDeletionRequestResult = { ok: true; archive: 'pending' | 'not_needed' } | { ok: false; message: string };

const FALLBACK_MESSAGE = 'We couldn’t confirm deletion. Check your connection and account before trying again.';

export async function requestAccountDeletion(
    fetcher: typeof fetch = fetch,
): Promise<AccountDeletionRequestResult> {
    try {
        const response = await fetcher('/api/user', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirm: ACCOUNT_DELETE_CONFIRMATION }),
        });
        const body = await response.json().catch(() => null) as {
            ok?: unknown; primary?: unknown; archive?: unknown; error?: unknown;
        } | null;
        if (response.ok && body?.ok === true && body.primary === 'removed'
            && (body.archive === 'pending' || body.archive === 'not_needed')) {
            return { ok: true, archive: body.archive };
        }
        return { ok: false, message: typeof body?.error === 'string' ? body.error : FALLBACK_MESSAGE };
    } catch {
        return { ok: false, message: FALLBACK_MESSAGE };
    }
}

// Older clients sent an empty array when leaving all shared homes.
export function isSafeDeletionSelection(value: unknown): boolean {
    return value === undefined || (Array.isArray(value) && value.length === 0);
}
