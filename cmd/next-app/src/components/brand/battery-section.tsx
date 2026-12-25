import { SectionCard } from '@/components/ui/SectionCard';

export function BatterySection() {
    return (
        <SectionCard bodyClassName="space-y-3">
            <h2 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-gray-100">
                Save your battery for peak rates.
            </h2>
            <p className="text-gray-700 dark:text-gray-300">
                Fill your Powerwall with extra solar during the day, then run the house from it when rates are high.
            </p>
        </SectionCard>
    );
}
