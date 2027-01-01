import { useEffect, useState } from 'react';
import { startVisiblePolling } from '@/lib/use-visible-polling';
import type { MobileLivePowerContract } from '@/lib/mobile-dashboard-contract';
import type { Product } from './contracts/product';
import { createProductPoller } from './product-card-polling';

export interface Reading {
    power: MobileLivePowerContract;
    received: Date;
}

interface Snapshot {
    products: readonly Product[];
    readings: Map<string, Reading>;
    lastUpdate: Date;
}

export function useProductReadings(products: readonly Product[]) {
    const [snapshot, setSnapshot] = useState<Snapshot>();
    useEffect(() => {
        if (!products.some(product => product.type === 'energy')) return;
        const controller = new AbortController();
        const poll = createProductPoller(products, controller.signal, (site, power) => {
            const received = new Date();
            setSnapshot(previous => {
                const readings = new Map(previous?.products === products ? previous.readings : undefined);
                readings.set(site.id, { power, received });
                return { products, readings, lastUpdate: received };
            });
        });
        const stop = startVisiblePolling(document, poll, 60_000, true);
        return () => {
            stop();
            controller.abort();
        };
    }, [products]);

    return snapshot?.products === products ? snapshot : undefined;
}
