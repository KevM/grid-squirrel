export function displayBill(total: number, code: string | null, available: boolean) {
    const currency = code === 'GBP' ? '£' : code === 'EUR' ? '€' : '$';
    if (!available) return { currency, displayCost: '--', costLabel: 'Pricing unavailable' };
    const credit = total < 0;
    return {
        currency,
        displayCost: `${credit ? '+' : ''}${currency}${Math.abs(total).toFixed(2)}`,
        costLabel: credit ? 'Total Credit' : 'Total Cost',
    };
}
