import { billCurrencySymbol, billNavigation } from '@/features/billing/presentation/bill-navigation';
import type { Metadata } from 'next';
import {readBillingAvailability} from '@/features/billing/server/billing-availability';
import { Temporal } from '@js-temporal/polyfill';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { SiteRepo } from '@/lib/site-repo';
import { getCurrentCycleStart, getNextCycleStart } from '@/features/billing/domain/billing-cycle';
import { getSiteLocalDate, formatSiteDate } from '@/lib/date-utils';
import { verifySiteAccess } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';

import { BillSummary } from '@/features/billing/components/BillSummary';
import { BillDateNav } from '@/features/billing/components/BillDateNav';
import { DataSyncer } from '@/features/history/components/DataSyncer';

import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { BRAND_NAME } from '@/lib/brand';

export const metadata: Metadata = { title: `Estimated Monthly Bill | ${BRAND_NAME}` };

export const dynamic = 'force-dynamic';

export default async function UsagePage({ params, searchParams }: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ date?: string; start?: string; end?: string }>;
}) {
    const { id } = await params;
    const query = await searchParams;
    const reason = await resolveReauthReason({ allowHomeRead: true });
    if (reason) {
        return <SignInRequired reason={reason} callbackPath={callbackPathWithQuery(`/site/${id}/usage`, query)} />;
    }

    const { date: queryDate, start: queryStart, end: queryEnd } = query;

    const hasAccess = await verifySiteAccess(id, 'read');
    if (!hasAccess) {
        return (
            <PageShell maxWidth="2xl" className="space-y-6">
                <PageHeader title="Estimated Monthly Bill" density="compact" />
                <SectionCard density="compact">
                    <p className="text-sm text-gray-600 dark:text-gray-300">Your account is not authorized for this site.</p>
                </SectionCard>
            </PageShell>
        );
    }

    const siteRepo = new SiteRepo();



    const site = await siteRepo.getSite(id);
    if (!site) {
        return (
            <PageShell maxWidth="2xl" className="space-y-6">
                <PageHeader title="Estimated Monthly Bill" density="compact" />
                <SectionCard density="compact">
                    <p className="text-sm text-gray-600 dark:text-gray-300">Site not found.</p>
                </SectionCard>
            </PageShell>
        );
    }

    const repo = createEnergyRepo(site.timezone);

    // Determine start/end dates
    let start: Date;
    let end: Date;
    let isCustomRange = false;

    if (queryStart && queryEnd) {
        // Custom Range Mode
        const [sy, sm, sd] = queryStart.split('-').map(Number);
        const [ey, em, ed] = queryEnd.split('-').map(Number);

        // Parse dates as site-local time, convert to UTC instant at midnight.
        start = getSiteLocalDate(sy, sm, sd, site.timezone);

        // Advance the calendar date before resolving midnight. Some days start at 01:00.
        const nextDay = Temporal.PlainDate.from({ year: ey, month: em, day: ed }).add({ days: 1 });
        end = getSiteLocalDate(nextDay.year, nextDay.month, nextDay.day, site.timezone);

        isCustomRange = true;
    } else {
        const [year, month, day] = (queryDate ?? '').split('-').map(Number);
        const refDate = queryDate && [year, month, day].every(Number.isFinite)
            ? getSiteLocalDate(year, month, day, site.timezone)
            : new Date();
        start = getCurrentCycleStart(site.billing_start_day, refDate, site.timezone);
        end = getNextCycleStart(site.billing_start_day, start, site.timezone);
    }

    const siteJson = site.json as import('@/lib/tesla-fleet-contract').EnergySiteInfo | null;
    const currencySymbol = billCurrencySymbol(siteJson?.tariff_content_v2?.currency);

    const billing = await readBillingAvailability(()=>repo.getUsageByTOU(id, start, end),[]);
    const usage=billing.value;

    const navigation = billNavigation(start, end, site.billing_start_day, site.timezone);
    const now = new Date();
    const isCurrentPeriod = !isCustomRange && now >= start && now < end;

    return (
        <PageShell
            maxWidth="2xl"
            padding="none"
            className="px-4 py-4 md:px-8 md:pt-2 md:pb-6 lg:px-24 lg:pt-2 lg:pb-6"
        >
            <div className="space-y-6 sm:space-y-8">
                <PageBreadcrumbs items={[
                    { label: site.name, href: `/site/${id}` },
                    { label: 'Usage' }
                ]} />

                <PageHeader
                    title="Estimated Monthly Bill"
                    density="compact"
                    actions={(
                        <BillDateNav
                        timeZone={site.timezone}
                        siteId={id}
                        billingDay={site.billing_start_day || 1}
                        {...navigation}
                        isCurrentPeriod={isCurrentPeriod}
                        isCustomRange={isCustomRange}
                        customStart={isCustomRange ? navigation.fullBillDateStr : undefined}
                        customEnd={isCustomRange ? formatSiteDate(new Date(end.getTime() - 1), site.timezone) : undefined}
                        />
                    )}
                />

                <DataSyncer siteId={id} siteTimezone={site.timezone} start={start} end={end} viewDate={start} />

                {billing.status==='complete' ? <BillSummary usage={usage} currencySymbol={currencySymbol} /> : (
                    <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900">
                        Historical pricing is missing for part of this period. Your energy history is available, but we cannot estimate a complete bill yet.
                    </div>
                )}
            </div>
        </PageShell>
    );
}
