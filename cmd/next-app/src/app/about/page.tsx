import { socialMetadata } from '@/lib/social-metadata';
import type { Metadata } from 'next';
import { BRAND_NAME } from '@/lib/brand';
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

const title = `About | ${BRAND_NAME}`;
const description = 'Compare the cost of using solar now, storing it in a Powerwall or selling it to the grid. Explore a sample day with Smart Shift.';

export const metadata: Metadata = { title, description, ...socialMetadata({ title, description }) };

/** Rebuild hourly so the sample bill follows the calendar. */
export const revalidate = 3600;

export default function AboutPage() {
    const sampleBill = buildSampleBillModel(new Date());
    return (
        <>
        <RedirectBanner />
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <div className="space-y-8">
                <BrandHero subline="See whether to charge the car now or wait until tonight." />

                <p className="text-xl text-gray-700 dark:text-gray-200">
                    Smart Shift estimates what you’d pay at each start time using your electricity rates.
                    If you have solar, it also accounts for the credit you’d give up by using that power at home.
                </p>

                <BatterySection />

                <SectionCard title="Sell extra solar or store it">
                    <div className="space-y-6 text-gray-700 dark:text-gray-300">
                        <p>
                            Say your utility pays 5.5¢ for each kWh you send to the grid at noon and charges
                            31¢ for each kWh you use at dinner. Storing that solar for dinner can save you
                            money. Taking advantage of that price difference is called <strong>energy arbitrage</strong>.
                        </p>

                        <ArbitrageScenarios />

                        <p>
                            A Time of Use plan splits the day into rate periods, like Peak and Off-Peak, each with
                            its own rate. The bigger the gap between them, the more a stored kWh is worth.
                        </p>
                    </div>
                </SectionCard>

                <SmartShiftSample />

                <SectionCard title="What it does">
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
