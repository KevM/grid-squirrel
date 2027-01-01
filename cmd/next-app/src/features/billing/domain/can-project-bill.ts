import type { MobileBillOutlook, MobileCurrentBill } from '@/lib/mobile-dashboard-contract';

/** Keep the eager household read and the projection itself behind the same prerequisites. */
export function canProjectBill(
    status: MobileCurrentBill['status'],
    outlook: MobileBillOutlook | null | undefined,
): boolean {
    return status !== 'incomplete-attribution' && !!outlook?.complete &&
        outlook.points.length > 0 && outlook.tariffTimeline.length > 0;
}
