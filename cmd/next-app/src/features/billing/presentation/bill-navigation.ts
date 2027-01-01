import { formatSiteDate, getSiteLocalComponents } from '@/lib/date-utils';
import { getCurrentCycleStart } from '../domain/billing-cycle';

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Reads use an exclusive end. Labels and custom date inputs show the last included day. */
export function billNavigation(start: Date, end: Date, billingDay: number, timeZone: string) {
    const first = getSiteLocalComponents(start, timeZone);
    const last = getSiteLocalComponents(new Date(end.getTime() - 1), timeZone);
    const dateRangeLabel = `${months[first.month - 1]} ${first.day} - ${months[last.month - 1]} ${last.day}, ${last.year}`;
    // Re-anchor from the previous cycle instead of subtracting a month from a clamped start.
    const previous = getCurrentCycleStart(billingDay, new Date(start.getTime() - 1), timeZone);
    const fullBillDateStr = formatSiteDate(start, timeZone);
    return {
        prevDateStr: formatSiteDate(previous, timeZone),
        nextDateStr: formatSiteDate(end, timeZone),
        dateRangeLabel,
        currentMonthVal: fullBillDateStr.slice(0, 7),
        fullBillDateStr,
    };
}

export function billCurrencySymbol(currency?: string | null) {
    return currency === 'GBP' ? '£' : currency === 'EUR' ? '€' : '$';
}
