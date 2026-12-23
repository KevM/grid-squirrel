import { isPaused, pausedResponse } from '@/lib/emergency-controls';

import { NextResponse } from 'next/server';
import { TrmnlService } from '@/lib/trmnl-service';
import { TrmnlInstallationRepo } from '@/lib/trmnl-installation-repo';
import { getCurrentUser, getAuthorizedSiteIds } from '@/lib/auth-checks';
import {
    extractTrmnlCarouselIndex,
    extractTrmnlComponentScreens,
    MAX_TRMNL_COMPONENT_SCREENS,
    mergeTrmnlComponentScreensIntoInstallationJson,
    normalizeTrmnlComponentScreens
} from '@/lib/trmnl-component-config';

import { isCrossOriginRequest } from '@/lib/request-security';
import { observeRoute, logEvent } from '@/lib/observability';

export const GET = observeRoute('/api/trmnl/manage', async (request: Request) => {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    const { searchParams } = new URL(request.url);
    const uuid = searchParams.get('uuid');

    if (!uuid) {
        return NextResponse.json({ error: 'Missing UUID' }, { status: 400 });
    }

    const service = new TrmnlService();
    const installation = await service.getInstallationByUuid(uuid);

    const viewer = await getCurrentUser();
    if (!viewer) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    if (installation?.installed_by_user_id !== viewer.id) {
        logEvent('info', 'trmnl.manage.unavailable', { reason: installation ? 'different-installer' : 'uuid-not-linked' });
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    if (!(await getAuthorizedSiteIds()).includes(installation.site_id)) {
        logEvent('info', 'trmnl.manage.unavailable', { reason: 'home-access-denied' });
        return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }
    const screens = extractTrmnlComponentScreens(installation.json);
    return NextResponse.json({
        site_id: installation.site_id,
        plugin_setting_id: installation.plugin_setting_id,
        component_screens: screens,
        carousel_index: extractTrmnlCarouselIndex(installation.json, screens.length)
    }, { headers: { 'Cache-Control': 'private, no-store' } });
});

function rejectSave(status: number, reason: string, error: string) {
    logEvent('warn', 'trmnl.manage.save-rejected', { status, reason });
    return NextResponse.json({ error }, { status });
}

export const POST = observeRoute('/api/trmnl/manage', async (request: Request) => {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    try {
        if (isCrossOriginRequest(request)) return rejectSave(403, 'cross-origin', 'Forbidden');
        const body = await request.json();
        const { uuid, site_id } = body;
        if (Array.isArray(body.component_screens) && (body.component_screens.length === 0 || body.component_screens.length > MAX_TRMNL_COMPONENT_SCREENS)) {
            return rejectSave(400, 'screen-count', `component_screens must have 1-${MAX_TRMNL_COMPONENT_SCREENS} entries`);
        }
        const componentScreens = normalizeTrmnlComponentScreens(body.component_screens);

        if (!uuid || !site_id) {
            return rejectSave(400, 'missing-fields', 'Missing uuid or site_id');
        }

        const viewer = await getCurrentUser();
        if (!viewer) return rejectSave(401, 'sign-in-required', 'Sign in required');

        const existingInstallation = await new TrmnlService().getInstallationByUuid(uuid);
        // Only operators should be able to distinguish missing links from access denials.
        if (!existingInstallation) return rejectSave(403, 'uuid-not-linked', 'Unauthorized');
        if (existingInstallation.installed_by_user_id !== viewer.id) {
            return rejectSave(403, 'different-installer', 'Unauthorized');
        }
        const homes = await getAuthorizedSiteIds();
        if (!homes.includes(existingInstallation.site_id)) return rejectSave(403, 'home-access-denied', 'Unauthorized');
        if (!homes.includes(site_id)) return rejectSave(403, 'target-home-access-denied', 'Unauthorized');

        const mergedJson = mergeTrmnlComponentScreensIntoInstallationJson(
            existingInstallation?.json ?? null,
            componentScreens
        );
        const installationRepo = new TrmnlInstallationRepo();
        const savedId = await installationRepo.upsertSettings(uuid, site_id, mergedJson, viewer.id);

        if (!savedId) {
            return rejectSave(404, 'installation-changed', 'Device no longer available');
        }

        return NextResponse.json({ success: true });
    } catch {
        return NextResponse.json({ error: 'Could not save settings' }, { status: 500 });
    }
});
