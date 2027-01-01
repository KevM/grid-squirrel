'use client';

import Link from 'next/link';
import { formatTouName } from '@/lib/format-utils';
import { deriveActiveTariffLabel } from '@/features/site-state/domain/derive';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusPill } from '@/components/ui/StatusPill';
import type { EnergyProduct, Product, VehicleProduct } from '../contracts/product';
import { useProductReadings, type Reading } from '../use-product-readings';

function VehicleIcon() {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-6 w-6 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5h16.5m-14.25 0-.75 3h3l.75-3m9.75 0 .75 3h-3l-.75-3M5.25 13.5l1.08-4.318A2.25 2.25 0 0 1 8.514 7.5h6.972a2.25 2.25 0 0 1 2.184 1.682l1.08 4.318M6.75 18.75h10.5" />
        </svg>
    );
}

function EnergySiteIcon() {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-6 w-6 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12l8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25" />
        </svg>
    );
}

function VehicleCard({ product }: { product: VehicleProduct }) {
    return (
        <SectionCard
            className="h-full bg-slate-50 transition-shadow hover:shadow-md dark:bg-slate-800"
            title={(
                <span className="flex items-center gap-2">
                    <VehicleIcon />
                    <span>{product.name}</span>
                </span>
            )}
            action={<StatusPill status={product.state} className="font-mono" />}
            bodyClassName="space-y-3"
        >
            <div className="space-y-2 text-sm text-gray-600 dark:text-gray-300">
                <div className="flex justify-between border-b border-gray-100 pb-1 dark:border-slate-700">
                    <span className="text-gray-500 dark:text-gray-400">VIN</span>
                    <span className="font-mono">{product.vin}</span>
                </div>
                <div className="flex justify-between border-b border-gray-100 pb-1 dark:border-slate-700">
                    <span className="text-gray-500 dark:text-gray-400">ID</span>
                    <span className="font-mono">{product.vehicleId}</span>
                </div>
                {product.optionCodes ? (
                    <div className="truncate text-xs text-gray-500 dark:text-gray-400" title={product.optionCodes}>
                        Options: {product.optionCodes}
                    </div>
                ) : null}
            </div>
            <div className="flex justify-end border-t border-gray-100 pt-3 dark:border-slate-700">
                <span className="text-xs italic text-gray-500 dark:text-gray-400">
                    Integrated via Tesla Fleet API
                </span>
            </div>
        </SectionCard>
    );
}

function kilowatts(watts: number | undefined) {
    return watts === undefined ? '--' : (watts / 1000).toFixed(1);
}

function EnergyCard({ product, reading }: { product: EnergyProduct; reading?: Reading }) {
    const live = reading?.power.live;
    const charge = reading?.power.stateOfCharge;
    const tariff = reading && product.tariffs
        ? deriveActiveTariffLabel(product.tariffs, product.timezone, reading.received)
        : product.currentTariff;
    return (
        <Link
            tabIndex={0}
            href={`/site/${product.id}/live`}
            className="block"
        >
            <SectionCard
                className="h-full cursor-pointer transition-shadow hover:shadow-md"
                title={(
                    <span className="flex items-center gap-2">
                        <EnergySiteIcon />
                        <span>{product.name}</span>
                    </span>
                )}
                bodyClassName="space-y-3"
            >
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                    <div>
                        <p className="text-amber-700 dark:text-amber-300">Solar: {kilowatts(live?.solarPower)} kW</p>
                        <p className="text-purple-700 dark:text-purple-300">Battery: {kilowatts(live?.batteryPower)} kW</p>
                        <p className="text-gray-600 dark:text-gray-300">
                            Charge: {charge == null ? '--' : `${Math.round(charge)}%`}
                        </p>
                    </div>
                    <div>
                        <p className="text-orange-700 dark:text-orange-300">Grid: {kilowatts(live?.gridPower)} kW</p>
                        <p className="text-blue-700 dark:text-blue-300">Home: {kilowatts(live?.loadPower)} kW</p>
                    </div>
                </div>
                <p className="wrap-anywhere text-sm text-gray-500 dark:text-gray-400">Rate period: {formatTouName(tariff)}</p>
            </SectionCard>
        </Link>
    );
}

export function ProductCards({ products }: { products: Product[] }) {
    const snapshot = useProductReadings(products);
    return (
        <>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {products.map(product => product.type === 'vehicle'
                    ? <VehicleCard key={product.id} product={product} />
                    : <EnergyCard key={product.id} product={product} reading={snapshot?.readings.get(product.id)} />
                )}
            </div>
            {products.some(product => product.type === 'energy') && (
                <div className="mt-8 text-center">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        Last updated: {snapshot?.lastUpdate.toLocaleTimeString() ?? '...'}
                    </p>
                </div>
            )}
        </>
    );
}
