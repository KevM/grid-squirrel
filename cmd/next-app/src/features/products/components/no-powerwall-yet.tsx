import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import { EnergyFlow } from '@/components/brand/energy-flow';

export function NoPowerwallYet() {
    return (
        <SectionCard
            className="mx-auto w-full max-w-2xl border-blue-200 bg-gradient-to-br from-blue-50 to-slate-50 dark:border-blue-900/50 dark:from-blue-950/30 dark:to-slate-950/30"
            title="No Tesla Energy Products Found"
            bodyClassName="space-y-4"
        >
            <p className="text-sm text-blue-900/90 dark:text-blue-100/90">
                You’re signed in, but this account has no Powerwall or other Tesla Energy site yet.
            </p>

            <div className="mx-auto w-full max-w-md">
                <EnergyFlow scenario="sunny" minute={20 * 60} />
            </div>

            <p className="text-center text-sm text-blue-900/90 dark:text-blue-100/90">
                When you add a Powerwall, sign in again to see it here.
            </p>
            <div className="flex justify-center">
                <Link tabIndex={0} href="/about">
                    <Button renderAs="span" variant="primary">
                        Learn how Grid Squirrel saves money
                    </Button>
                </Link>
            </div>
        </SectionCard>
    );
}
