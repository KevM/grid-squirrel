import { expect, it } from 'vitest';
import { billCurrencySymbol, billNavigation } from './bill-navigation';

it('links back to January 31 from a clamped February cycle and excludes the next cycle', () => {
    expect(billNavigation(new Date('2026-02-28T06:00Z'), new Date('2026-03-31T05:00Z'), 31, 'America/Chicago')).toEqual({
        prevDateStr: '2026-01-31', nextDateStr: '2026-03-31', fullBillDateStr: '2026-02-28',
        currentMonthVal: '2026-02', dateRangeLabel: 'Feb 28 - Mar 30, 2026',
    });
});

it('uses site-local dates across the year boundary east of UTC', () => {
    expect(billNavigation(new Date('2026-12-31T10:00Z'), new Date('2027-01-31T10:00Z'), 1, 'Pacific/Kiritimati'))
        .toMatchObject({ prevDateStr: '2026-12-01', currentMonthVal: '2027-01', dateRangeLabel: 'Jan 1 - Jan 31, 2027' });
});

it('preserves the bill currency fallback', () => {
    expect(['GBP', 'EUR', 'USD', undefined].map(billCurrencySymbol)).toEqual(['£', '€', '$', '$']);
});
