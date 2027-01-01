import { verifySiteToken } from '@/lib/auth-jwt';
import { assignedHomeNotices } from '@/lib/home-admin-request';
import { logEvent } from '@/lib/observability';
import { isPaused, pausedResponse } from '@/lib/emergency-controls';
import { NextResponse } from 'next/server';
import { SiteRepo } from '@/lib/site-repo';
import { cookies } from 'next/headers';
import { SiteService } from '@/lib/site-service';
import { Site } from '@/lib/db';
import { withRequestContext } from '@/lib/request-context';

export async function GET(request: Request) {
    return withRequestContext(async () => {
        try {
        const { searchParams } = new URL(request.url);
        const uuid = request.headers.get('X-Trmnl-Uuid')?.trim() || searchParams.get('uuid');
        const authHeader = request.headers.get('Authorization');
        const token = authHeader?.startsWith('Bearer ')
            ? authHeader.slice('Bearer '.length).trim()
            : request.headers.get('X-Trmnl-Token')?.trim() || null;

        const cookieStore = await cookies();
        const siteAuthToken = cookieStore.get('site_auth')?.value;

        // AUTH STRATEGY:
        // 1. Site Auth (User) - Returns all authorized sites
        // 2. Trmnl Token (Device) - Returns ONLY the linked site (if any)

        const repo = new SiteRepo();
        let sites: Site[] = [];

        if (token && uuid) {
            // Check Trmnl Auth
            try {
                // Let's use `site_auth` if available FIRST.
                if (siteAuthToken) {
                    const service = new SiteService({ siteRepo: repo, siteAuthToken });
                    sites = await service.getAuthorizedSites();
                } else {
                    if (await isPaused('trmnl_paused')) return pausedResponse();
                    // Trmnl Auth Fallback
                    const { verifyTrmnlToken } = await import('@/features/trmnl/server/trmnl-auth');
                    await verifyTrmnlToken(token, uuid);

                    // If verified, require the original installer to remain active and a member of the site.
                    const { TrmnlInstallationRepo } = await import('@/features/trmnl/server/trmnl-installation-repo');
                    const bound = await new TrmnlInstallationRepo().findByUuidWithSite(uuid);

                    if (bound?.site) {
                        sites = [bound.site];
                    }
                }
            } catch {
                // Ignore, proceed to 401
            }
        }

        if (sites.length === 0) {
            if (!siteAuthToken) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            }

            const service = new SiteService({
                siteRepo: repo,
                siteAuthToken
            });
            sites = await service.getAuthorizedSites();
        }

        // SiteService has already checked revocation and selected the authorized rows.
        // A display credential must never receive the installer's personal notice.
        let notices = new Map<string, string>();
        if (siteAuthToken && sites.length && !token && !uuid) {
            try {
                const viewer = verifySiteToken(siteAuthToken);
                if (viewer?.sub) {
                    notices = await assignedHomeNotices(sites.map(site => site.id), {
                        id: viewer.sub, sessionVersion: viewer.sv ?? 0,
                    });
                }
            } catch {
                logEvent('warn', 'home.admin.notice.failed', { action: 'sites' });
            }
        }

        const result = sites.map(s => ({
            id: s.id,
            homeAdminNoticeKey: notices.get(s.id),
            name: s.name,
            utility: s.utility ?? 'Unknown Utility',
            billingDay: s.billing_start_day || 1,
            billingDayConfirmed: s.billing_start_day_confirmed_at != null
        }));

        return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('Unauthorized:')) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            }
            console.error('Failed to fetch sites');
            return NextResponse.json({ error: 'Failed to fetch sites' }, { status: 500 });
        }
    });
}
