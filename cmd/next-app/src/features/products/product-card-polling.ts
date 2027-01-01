import { fetchSitePower, isValidSiteId } from '@/features/site-state/site-live-data-client';
import type { MobileLivePowerContract } from '@/lib/mobile-dashboard-contract';
import type { EnergyProduct, Product } from './contracts/product';

export function createProductPoller(
    products: readonly Product[],
    signal: AbortSignal,
    onData: (product: EnergyProduct, data: MobileLivePowerContract) => void,
    fetchCard = fetchSitePower,
) {
    const sites = products.filter((product): product is EnergyProduct =>
        product.type === 'energy' && isValidSiteId(product.id));
    const pending = new Set<string>();

    // A slow site must not block fresh readings for the other cards.
    return () => Promise.all(sites.map(async site => {
        if (signal.aborted || pending.has(site.id)) return;
        pending.add(site.id);
        try {
            const power = await fetchCard(site.id, { cached: true, signal });
            if (!signal.aborted) onData(site, power);
        } catch (error) {
            if (!signal.aborted) console.error(`Failed to load live data for ${site.name}`, error);
        } finally {
            pending.delete(site.id);
        }
    }));
}
