import type { Tariff } from '@/lib/db-types';

export interface EnergyProduct {
    type: 'energy';
    id: string;
    name: string;
    currentTariff: string;
    tariffs?: Tariff[];
    timezone?: string;
}

export interface VehicleProduct {
    type: 'vehicle';
    id: string;
    name: string;
    vin: string;
    state?: string;
    vehicleId?: number;
    optionCodes?: string;
}

export type Product = EnergyProduct | VehicleProduct;
