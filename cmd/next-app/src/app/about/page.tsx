import Link from 'next/link';

import { SmartShiftSample } from '@/components/brand/smart-shift-sample';
import { BatterySection } from '@/components/brand/battery-section';
import { BrandHero } from '@/components/brand/brand-hero';
import { RedirectBanner } from '@/components/brand/RedirectBanner';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';

import { ArbitrageScenarios } from './arbitrage-scenarios';
import { FeatureGrid } from './feature-grid';
import { MobileAppCallout } from './mobile-app-callout';
import { buildSampleBillModel } from './sample-bill-model';

/** Rebuild hourly so the sample bill follows the calendar. */
export const revalidate = 3600;

export default function AboutPage() {
    const sampleBill = buildSampleBillModel(new Date());
    return (
        <>
        <RedirectBanner />
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <div className="space-y-8">
                <BrandHero subline="Time your heavy energy use for when grid power is cheapest, and save your battery for when rates spike." />

                <p className="text-xl text-gray-700 dark:text-gray-200">
                    On a Time of Use plan, your battery can store cheaper power for peak hours.
                    If you have solar, you can also save midday sunshine for the evening.
                </p>

                <BatterySection />

                <SectionCard title="Time of Use rate plans">
                    <div className="space-y-6 text-gray-700 dark:text-gray-300">
                        <p>
                            Most people are used to paying one flat rate for electricity. On a <strong>Time of Use</strong>{' '}
                            rate plan, the price depends on when you use it. Your utility splits the day into{' '}
                            <em>rate periods</em>, like Peak and Off-Peak, and each rate period has its own rate. Peak is
                            often two or three times the Off-Peak rate.
                        </p>
                        <p>
                            A Powerwall turns that difference into savings. It stores energy when grid power is cheap, or
                            from your solar panels, and powers your home during Peak instead of the grid. That is{' '}
                            <strong>energy arbitrage</strong>.
                        </p>

                        <ArbitrageScenarios />

                        <p>
                            Smart Shift uses your rates to find a cheaper time to run the dishwasher or charge your car.
                        </p>
                    </div>
                </SectionCard>

                <SmartShiftSample />

                <SectionCard title="How it works">
                    <FeatureGrid bill={sampleBill} />
                </SectionCard>

                <MobileAppCallout />

                <section aria-label="Integrations">
                    <SectionCard title="Works with">
                        <ul className="space-y-3 text-gray-700 dark:text-gray-300">
                            <li>
                                <Link tabIndex={0} href="/trmnl" className="font-semibold text-primary underline">
                                    TRMNL
                                </Link>{' '}
                                shows today&apos;s energy and your rate periods on an e-ink display at home.
                            </li>
                            <li>
                                <Link tabIndex={0} href="/mcp" className="font-semibold text-primary underline">
                                    AI apps
                                </Link>{' '}
                                like Claude and ChatGPT can answer questions about your home&apos;s energy use once you
                                connect them.
                            </li>
                        </ul>
                    </SectionCard>
                </section>
            </div>
        </PageShell>
        </>
    );
}
