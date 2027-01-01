import { describe, expect, it } from 'vitest';
import { decodeDayLedger, encodeDayLedger, readStoredDayLedger } from './day-ledger';

describe('solar day ledger', () => {
    it('preserves gaps and unknown codes without shifting subsequent days', () => {
        const days = { '2024-02-28': 'clear', '2024-03-01': 'cloudy', '2024-03-02': 'none' } as const;
        const { firstDay, types } = encodeDayLedger(days);
        expect(types).toBe('c-on');
        expect(decodeDayLedger(firstDay, types)).toEqual(days);
        expect(readStoredDayLedger(firstDay, 'c?on')).toEqual(days);
    });

    it('tolerates a malformed stored date in the UI while keeping strict decoding for writes', () => {
        expect(readStoredDayLedger('invalid', 'co')).toEqual({});
        expect(() => decodeDayLedger('invalid', 'co')).toThrow('Invalid site-local day key');
    });
});
