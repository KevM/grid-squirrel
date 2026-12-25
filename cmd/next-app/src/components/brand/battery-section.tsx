import { getImageProps } from 'next/image';
import heroMidday from '../../../public/home/hero-midday.jpg';
import heroEvening from '../../../public/home/hero-evening.jpg';

import { SectionCard } from '@/components/ui/SectionCard';

/** "Save your battery for peak rates": the midday photo in light mode, the evening one in dark. */
export function BatterySection() {
    const common = {
        alt: 'A home with rooftop solar and a battery',
        width: 2100,
        height: 900,
        sizes: '(max-width: 640px) 100vw, 448px',
    };
    const {
        props: { srcSet: eveningSrcSet },
    } = getImageProps({ ...common, src: heroEvening });
    const {
        props: { srcSet: middaySrcSet, alt, ...middayRest },
    } = getImageProps({ ...common, src: heroMidday });
    return (
        <SectionCard bodyClassName="grid items-center gap-6 sm:grid-cols-2">
            <div className="space-y-3">
                <h2 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-gray-100">
                    Save your battery for peak rates.
                </h2>
                <p className="text-gray-700 dark:text-gray-300">
                    Fill your Powerwall with extra solar during the day, then run the house from it when rates are high.
                </p>
            </div>
            <picture className="block w-full">
                <source media="(prefers-color-scheme: dark)" srcSet={eveningSrcSet} sizes={common.sizes} />
                <img {...middayRest} srcSet={middaySrcSet} alt={alt} className="block h-auto w-full rounded-xl" />
            </picture>
        </SectionCard>
    );
}
