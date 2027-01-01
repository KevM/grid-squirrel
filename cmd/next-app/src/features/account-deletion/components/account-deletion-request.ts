import { ACCOUNT_DELETE_CONFIRMATION, isDeletionReceipt, type DeletionReceipt } from '../contracts/deletion';

export type AccountDeletionRequestResult = { ok: true; archive: DeletionReceipt['archive'] } | { ok: false; message: string };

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
        const body: unknown = await response.json().catch(() => null);
        if (response.ok && isDeletionReceipt(body)) {
            return { ok: true, archive: body.archive };
        }
        const message = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
            ? body.error : FALLBACK_MESSAGE;
        return { ok: false, message };
    } catch {
        return { ok: false, message: FALLBACK_MESSAGE };
    }
}
