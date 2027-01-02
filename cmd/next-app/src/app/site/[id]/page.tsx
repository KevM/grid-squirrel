import { reportCorePrewarm, warmCoreInBackground } from './core-prewarm';
import { SolarAnalysisPanels } from '@/features/solar/components/SolarAnalysisPanels';
import type { Metadata } from 'next';
import { HomeAdminRequestCard } from '@/features/dashboard/components/HomeAdminRequestCard';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { loadDashboardContext, showReturningSetup } from '@/features/dashboard/server/load-dashboard-context';
import { observePage, setLogContext, setPageTab, timePageStage } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SiteService } from '@/lib/site-service';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { after } from 'next/server';
import type { ReactNode } from 'react';

import { BillSummary } from '@/features/billing/components/BillSummary';
import { loadBillTab } from '@/features/estimated-bill/server/load-bill-tab';
import { warmPreviewBillPricing } from '@/features/billing/server/bill-pricing-wasm';
import { warmPWUsageCoreWasm } from '@/lib/pwusage-core-wasm';
import { DataSyncer } from '@/features/history/components/DataSyncer';
import { ReturningSetupNotice } from '@/features/dashboard/components/ReturningSetupNotice';
import { SiteSetup } from '@/features/dashboard/components/SiteSetup';
import { BillDateNav } from '@/features/billing/components/BillDateNav';

import { SiteTabs } from '@/features/dashboard/components/SiteTabs';
import { SolarOnboardingBanner } from '@/features/solar/components/SolarOnboardingBanner';
import { EstimatedBillView } from '@/features/estimated-bill/components/EstimatedBillView';
import { LazyHistoryTab, LazySettingsView, LazySmartShiftView } from '@/features/dashboard/components/SiteTabPanels';
import { parseSiteSettingsSection } from '@/lib/site-settings';
import { parseSmartShiftJobPick, smartShiftJobCookieName } from '@/features/smart-shift/domain/job-pick';
import { LAST_SITE_TAB_COOKIE, parseSiteTab, type SiteTabId } from '@/features/dashboard/domain/site-tabs';
import { historyEarliestDate } from '@/features/history/domain/history-days-urls';
import { FullHistoryCard } from '@/features/full-history/components/FullHistoryCard';
import { FullHistoryNote } from '@/features/full-history/components/FullHistoryNote';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { BRAND_NAME } from '@/lib/brand';
import { loadSmartShiftTab } from '@/features/smart-shift/server/load-smart-shift-tab';

export const metadata: Metadata = { title: `Site Overview | ${BRAND_NAME}` };

export const dynamic = 'force-dynamic';
// The project default is 10 s (fluid compute off). A cold Smart Shift render (Wasm fetch,
// calendar sync, two bill reads) plus its after() work runs past that, and each timeout kills
// the instance so the next request is cold again. 60 s is the Hobby cap.
export const maxDuration = 60;

function scheduleBackground(fn: () => Promise<void>) {
    try {
        after(fn);
    } catch {
        // Outside Next.js request lifecycle (e.g. unit tests).
    }
}

export default observePage('/site/[id]', async function SitePage({ params, searchParams }: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ date?: string; view?: string; section?: string; billPricing?: string }>;
}) {
    reportCorePrewarm();
    const { id } = await params;
    const query = await searchParams;
    const callbackPath = callbackPathWithQuery(`/site/${id}`, query);
    // Both checks share session validation. Site data still waits for both decisions.
    const [reason, canRead] = await Promise.all([
        timePageStage('reauthMs', () => resolveReauthReason({ allowHomeRead: true })),
        timePageStage('membershipMs', () => verifySiteAccess(id, 'read')),
    ]);
    if (reason) return <SignInRequired reason={reason} callbackPath={callbackPath} />;

    setLogContext({ siteId: id });
    const { date: queryDate, view, section, billPricing } = query;
    const cookieStore = await cookies();
    // Explicit ?view= always wins; otherwise use the browser's remembered tab cookie so SSR
    // renders the right tab on the first pass without a client-side redirect and double render.
    const activeTab: SiteTabId = view !== undefined
        ? parseSiteTab(view)
        : parseSiteTab(cookieStore.get(LAST_SITE_TAB_COOKIE)?.value);
    setPageTab(activeTab);
    const settingsSection = activeTab === 'settings' ? parseSiteSettingsSection(section) : null;
    if (process.env.PWUSAGE_WASM_BACKGROUND === '1') {
        if (canRead) warmCoreInBackground();
    } else if (activeTab === 'bill') {
        warmPreviewBillPricing(billPricing);
        if (!queryDate) {
            warmPWUsageCoreWasm();
        }
    } else if (activeTab === 'smart-shift') {
        warmPWUsageCoreWasm();
    }

    const siteAuthToken = cookieStore.get('site_auth')?.value;
    const siteRepo = new SiteRepo();
    const siteService = new SiteService({
        siteRepo,
        siteAuthToken,
        verifyAccess: async siteId => siteId === id && canRead,
    });

    const result = await timePageStage('siteDataMs', () => siteService.loadSitePageData(id, queryDate, { view: activeTab }));

    if (result.status === 'unauthorized') {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard
                    className="w-full"
                    title="Unauthorized"
                    description="You do not have permission to view this site."
                >
                    <div className="space-y-4">
                        <Alert variant="danger">
                            <AlertTitle>Access denied</AlertTitle>
                            <AlertDescription>
                                Your account is not authorized for this site.
                            </AlertDescription>
                        </Alert>
                        <Link tabIndex={0} href="/products">
                            <Button renderAs="span" variant="outline">Return to My Products</Button>
                        </Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    if (result.status === 'auth-failure') {
        // The site's selected connection can fail while the viewer's own grant
        // is healthy (admin or shared member). Only a viewer who needs to sign
        // in gets the sign-in screen; anyone else sees the site-specific error.
        const lateReason = await resolveReauthReason({ allowHomeRead: true });
        if (lateReason) return <SignInRequired reason={lateReason} callbackPath={callbackPath} />;
        return (
            <PageShell>
                <Alert variant="danger">
                    <AlertTitle>Tesla connection unavailable</AlertTitle>
                    <AlertDescription>This site’s Tesla connection isn’t working right now. Ask the person who connected it, or the site owner, to sign in and reconnect it.</AlertDescription>
                </Alert>
                <Link tabIndex={0} href="/products">
                    <Button renderAs="span" variant="outline">Return to My Products</Button>
                </Link>
            </PageShell>
        );
    }

    if (result.status === 'not-found') {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard
                    className="w-full"
                    title="Site Not Found"
                    description="We could not find a site for the selected id."
                >
                    <div>
                        <Link tabIndex={0} href="/products">
                            <Button renderAs="span" variant="outline">Back to Products</Button>
                        </Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    // Share a lazy lookup across setup, section reads and optional forecast planning.
    let member: Promise<string | undefined> | undefined;
    const getMemberId = () => member ??= timePageStage('memberMs', () => getCurrentUser().then(user => user?.id));

    if (result.status === 'needs-setup') {
        return <SiteSetup siteId={id} returning={await showReturningSetup(siteRepo, id, getMemberId)} />;
    }

    const {
        site,
        billingDay,
        prevDateStr,
        nextDateStr,
        isCurrentPeriod,
        dateRangeLabel,
        currentMonthVal,
        fullBillDateStr,
        historyRevision,
        activeTariffId,
        activeTouName,
        currencySymbol,
        dateStr,
        start,
        end,
        refDate
    } = result;

    // Both loaders need a ready site, but neither depends on the other's result.
    const loadTab = async () => {
        if (activeTab === 'smart-shift') {
            const data = await timePageStage('tabMs', () => loadSmartShiftTab(site, {
                jobPick: parseSmartShiftJobPick(cookieStore.get(smartShiftJobCookieName(id))?.value),
                memberId: getMemberId(),
                scheduleBackground,
            }));
            return { view: activeTab, data } as const;
        }
        if (activeTab === 'bill') {
            const data = await timePageStage('tabMs', () => loadBillTab(result, {
                billPricing,
                getMemberId,
                scheduleBackground,
            }));
            return { view: activeTab, data } as const;
        }
        if (activeTab === 'history') return { view: activeTab } as const;
        return { view: activeTab } as const;
    };
    const [{ historyAccess, connection, settings, homeAdminRequest, returningSetup }, tab] = await Promise.all([
        timePageStage('dashboardMs', () => loadDashboardContext(id, siteRepo, settingsSection, getMemberId)),
        loadTab(),
    ]);

    const savedOnly = connection !== 'connected';
    const installedDate = historyEarliestDate(site.installed, site.timezone, site.fresh_history_start);

    let tabContent: ReactNode;
    if (tab.view === 'history') {
        tabContent = (
            <LazyHistoryTab
                siteId={id}
                siteName={site.name}
                defaultDate={dateStr}
                siteTimezone={site.timezone}
                earliestDate={installedDate}
                displayMode={site.timezone_display_mode || 'SITE'}
                savedOnly={savedOnly}
                historyAccess={savedOnly ? null : historyAccess}
                installed={installedDate}
            />
        );
    } else if (tab.view === 'settings') {
        tabContent = (
            <LazySettingsView
                site={{
                    id: site.id,
                    timezone: site.timezone,
                    timezone_display_mode: site.timezone_display_mode,
                    sankey_renderer: site.sankey_renderer,
                    billing_start_day: site.billing_start_day,
                }}
                showTesla={accountsSignInEnabled()}
                section={settingsSection}
                date={queryDate}
                {...settings}
                historyAccess={historyAccess}
                installed={installedDate}
            />
        );
    } else if (tab.view === 'smart-shift') {
        const { smartShiftModel, smartShiftPresentation, evForecast } = tab.data;
        tabContent = (
            <LazySmartShiftView
                siteId={id}
                initialModel={smartShiftModel}
                initialPresentation={smartShiftPresentation}
                initialEvForecast={evForecast}
            />
        );
    } else {
        const { pricedUsage, outlookModel, plannedEvForecast } = tab.data;
        tabContent = (
            <EstimatedBillView
                outlookModel={outlookModel}
                plannedEvForecast={plannedEvForecast}
                savingsSlot={isCurrentPeriod ? (
                    <SolarAnalysisPanels key={site.id} siteId={site.id} timeZone={site.timezone} surface="bill"
                        freshAfter={historyAccess?.completedAt ?? null}
                        historyNote={<FullHistoryNote siteId={id} access={historyAccess} installed={installedDate} />} />
                ) : null}
                billNavSlot={
                    <BillDateNav
                        timeZone={site.timezone}
                        siteId={id}
                        billingDay={billingDay}
                        prevDateStr={prevDateStr}
                        nextDateStr={nextDateStr}
                        isCurrentPeriod={isCurrentPeriod}
                        dateRangeLabel={dateRangeLabel}
                        currentMonthVal={currentMonthVal}
                        fullBillDateStr={fullBillDateStr}
                    />
                }
                billSummarySlot={
                    <BillSummary usage={pricedUsage} activeTariffId={activeTariffId} activeTouName={activeTouName} currencySymbol={currencySymbol} />
                }
            />
        );
    }

    return (
        <PageShell maxWidth="7xl" padding="compact">
            <PageHeader
                title={site.name}
                description={<span className="hidden sm:inline">Estimated bill, energy history, Smart Shift, and settings.</span>}
                className="mb-4"
            />
            {connection === 'unknown' ? <Alert className="mb-4">
                <AlertTitle>We couldn’t check the Tesla connection.</AlertTitle>
                <AlertDescription>You can still browse saved readings. Refresh the page to try again.</AlertDescription>
            </Alert> : savedOnly ? <Alert className="mb-4">
                <AlertTitle>Reconnect Tesla to update your data.</AlertTitle>
                <AlertDescription>Stored history is still available. Check each reading’s timestamp.</AlertDescription>
                <Link tabIndex={0} href={`/login?callback=${encodeURIComponent(callbackPath)}`} prefetch={false}>Reconnect Tesla</Link>
            </Alert> : activeTab !== 'settings' && (
                <DataSyncer siteId={id} siteTimezone={site.timezone} start={start} end={end} viewDate={refDate} historyRevision={historyRevision} refreshPage={activeTab === 'bill'} />
            )}

            {returningSetup && <ReturningSetupNotice key={id} siteId={id} />}
            {homeAdminRequest && (
                <HomeAdminRequestCard key={homeAdminRequest.key} siteId={id} name={site.name} settings={activeTab === 'settings'} request={homeAdminRequest} />
            )}
            {!savedOnly && <SolarOnboardingBanner siteId={id} />}
            {!savedOnly && <FullHistoryCard siteId={id} access={historyAccess} installed={installedDate} />}

            <SiteTabs activeTab={activeTab}>
                {tabContent}
            </SiteTabs>
        </PageShell>
    );
});
