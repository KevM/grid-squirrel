import { deriveActiveTariffLabel } from '@/features/site-state/domain/derive';
import { getAuthorizedSites, getCurrentUser } from '@/lib/auth-checks';
import { SiteRepo } from '@/lib/site-repo';
import { createTeslaClientForUser } from '@/lib/tesla-client-factory';
import type { EnergyProduct, VehicleProduct } from '../contracts/product';

async function loadVehicles(): Promise<VehicleProduct[]> {
    const user = await getCurrentUser();
    if (!user) return [];
    try {
        const client = await createTeslaClientForUser(user.id);
        if (!client) return [];
        const fleet = await client.getProducts();
        return fleet
            .filter(product => product.resource_type === 'vehicle' || !!product.vehicle_id || !!product.vin)
            .map(product => ({
                type: 'vehicle',
                id: `vehicle-${product.vehicle_id?.toString() || product.id_s || product.id}`,
                name: product.display_name || product.site_name || 'Tesla Vehicle',
                vin: product.vin || '--',
                state: product.state,
                vehicleId: product.vehicle_id,
                optionCodes: product.option_codes,
            }));
    } catch (error) {
        console.warn('[ProductsPage] Failed to load vehicle products:', error);
        return [];
    }
}

async function loadEnergySites(): Promise<EnergyProduct[]> {
    const sites = await getAuthorizedSites('read');
    const repo = new SiteRepo();
    const configs = await Promise.all(sites.map(site => repo.getSite(site.id).catch(error => {
        console.warn('[ProductsPage] Failed to load site tariffs:', error);
        return null;
    })));
    const now = new Date();
    return sites.map(({ id, name }, index) => {
        const config = configs[index];
        const tariffs = config?.tariffs;
        return {
            type: 'energy', id, name,
            currentTariff: tariffs ? deriveActiveTariffLabel(tariffs, config?.timezone, now) : 'Unknown',
            ...(tariffs ? { tariffs, timezone: config?.timezone } : {}),
        };
    });
}

/** Only called after the route verifies the session. Vehicle failures leave authorized homes visible. */
export async function loadProducts(hideEnergy: boolean) {
    const [vehicles, sites] = await Promise.all([loadVehicles(), hideEnergy ? [] : loadEnergySites()]);
    return { products: [...sites, ...vehicles], hasEnergyProducts: sites.length > 0 };
}
