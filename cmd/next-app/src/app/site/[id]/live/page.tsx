import { loadLiveDetail } from '@/features/live/server/load-live-detail';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { after } from 'next/server';
import { SiteRepo } from '@/lib/site-repo';
import type { SiteWithTariffs } from '@/lib/db-types';
import { verifySiteAccess } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { LiveDetailClient } from '@/features/live/components/LiveDetailClient';
import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { BRAND_NAME } from '@/lib/brand';

export const metadata: Metadata = { title: `Live Detail | ${BRAND_NAME}` };

export const dynamic = 'force-dynamic';

function LiveDetailFallback() {
    return (
        <div role="status" className="space-y-6">
            <p className="text-xs text-gray-500 dark:text-gray-400">Loading live details…</p>
        </div>
    );
}

async function LiveDetailContent({ site }: { site: SiteWithTariffs }) {
    const props = await loadLiveDetail(site, task => {
        try { after(task); } catch { /* outside request lifecycle */ }
    });
    return <LiveDetailClient {...props} />;
}

export default async function SiteLivePage({
    params,
    searchParams
}: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ action?: string }>;
}) {
    const { id } = await params;
    const query = await searchParams;
    const reason = await resolveReauthReason({ allowHomeRead: true });
    if (reason) {
        return <SignInRequired reason={reason} callbackPath={callbackPathWithQuery(`/site/${id}/live`, query)} />;
    }

    const hasAccess = await verifySiteAccess(id, 'read');
    if (!hasAccess) {
        return (
            <PageShell maxWidth="xl" className="flex items-center justify-center">
                <SectionCard className="w-full" title="Unauthorized" description="You do not have permission to view this site.">
                    <div className="space-y-4">
                        <Alert variant="danger">
                            <AlertTitle>Access denied</AlertTitle>
                            <AlertDescription>Your account is not authorized for this site.</AlertDescription>
                        </Alert>
                        <Link tabIndex={0} href="/products"><Button renderAs="span" variant="outline">Return to My Products</Button></Link>
                    </div>
                </SectionCard>
            </PageShell>
        );
    }

    const siteRepo = new SiteRepo();
    const site = await siteRepo.getSite(id);

    if (!site) {
        return (
            <PageShell maxWidth="xl">
                <SectionCard title="Site not found"><p className="text-sm">No site exists for the given id.</p></SectionCard>
            </PageShell>
        );
    }

    return (
        <PageShell maxWidth="2xl" padding="none" className="px-4 py-4 md:px-8 md:pt-2 md:pb-6 lg:px-24 lg:pt-2 lg:pb-6">
            <div className="space-y-6">
                <PageBreadcrumbs items={[{ label: site.name, href: `/site/${id}` }, { label: 'Live' }]} />
                <PageHeader title="Live detail" density="compact" />
                <Suspense fallback={<LiveDetailFallback />}>
                    <LiveDetailContent site={site} />
                </Suspense>
            </div>
        </PageShell>
    );
}
