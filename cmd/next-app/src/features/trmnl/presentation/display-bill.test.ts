import { expect, it } from 'vitest';
import { displayBill } from './display-bill';

it('distinguishes credit, zero cost and unavailable pricing', () => {
    expect(displayBill(-3, 'GBP', true)).toMatchObject({ displayCost: '+£3.00', costLabel: 'Total Credit' });
    expect(displayBill(0, 'EUR', true)).toMatchObject({ displayCost: '€0.00', costLabel: 'Total Cost' });
    expect(displayBill(0, null, false)).toMatchObject({ displayCost: '--', costLabel: 'Pricing unavailable' });
});
