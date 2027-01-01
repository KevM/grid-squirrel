export const ACCOUNT_DELETE_CONFIRMATION = 'DELETE';

// Older clients sent an empty array when leaving all shared homes.
export function isSafeDeletionSelection(value: unknown): boolean {
    return value === undefined || (Array.isArray(value) && value.length === 0);
}

export type DeletionReceipt = {
    ok: true;
    primary: 'removed';
    archive: 'pending' | 'not_needed';
};

export function deletionReceipt(sitesDeleted: number): DeletionReceipt {
    return { ok: true, primary: 'removed', archive: sitesDeleted > 0 ? 'pending' : 'not_needed' };
}

export function isDeletionReceipt(value: unknown): value is DeletionReceipt {
    return typeof value === 'object' && value !== null
        && 'ok' in value && value.ok === true
        && 'primary' in value && value.primary === 'removed'
        && 'archive' in value && (value.archive === 'pending' || value.archive === 'not_needed');
}
