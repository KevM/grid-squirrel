import { describe, expect, it } from 'vitest';
import { deletionReceipt, isDeletionReceipt, isSafeDeletionSelection } from './deletion';

describe('deletion contract', () => {
    it.each([[0, 'not_needed'], [2, 'pending']] as const)('recognizes the receipt for %i removed homes', (count, archive) => {
        const receipt = deletionReceipt(count);
        expect(receipt.archive).toBe(archive);
        expect(isDeletionReceipt(receipt)).toBe(true);
    });

    it('requires explicit primary removal and a known archive state', () => {
        const valid = deletionReceipt(1);
        for (const value of [null, true, {}, { ...valid, ok: false }, { ...valid, primary: 'pending' }, { ...valid, archive: 'done' }]) {
            expect(isDeletionReceipt(value)).toBe(false);
        }
    });

    it('accepts only absent or empty legacy selections', () => {
        expect(isSafeDeletionSelection(undefined)).toBe(true);
        expect(isSafeDeletionSelection([])).toBe(true);
        for (const value of [null, {}, 'site', ['site']]) expect(isSafeDeletionSelection(value)).toBe(false);
    });
});
