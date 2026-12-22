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

export async function POST(request: Request) {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    try {
        if (isCrossOriginRequest(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        const body = await request.json();
        const { uuid, site_id } = body;
        if (Array.isArray(body.component_screens) && (body.component_screens.length === 0 || body.component_screens.length > MAX_TRMNL_COMPONENT_SCREENS)) {
            return NextResponse.json({ error: `component_screens must have 1-${MAX_TRMNL_COMPONENT_SCREENS} entries` }, { status: 400 });
        }
        const componentScreens = normalizeTrmnlComponentScreens(body.component_screens);

        if (!uuid || !site_id) {
            return NextResponse.json({ error: 'Missing uuid or site_id' }, { status: 400 });
        }

        const trmnlService = new TrmnlService();
        const existingInstallation = await trmnlService.getInstallationByUuid(uuid);
        const viewer = await getCurrentUser();
        const homes = await getAuthorizedSiteIds();
        if (!viewer) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
        if (existingInstallation?.installed_by_user_id !== viewer.id
            || !homes.includes(existingInstallation.site_id) || !homes.includes(site_id)) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }
        const mergedJson = mergeTrmnlComponentScreensIntoInstallationJson(
            existingInstallation?.json ?? null,
            componentScreens
        );
        const pluginSettingId = existingInstallation.plugin_setting_id;
        const installationRepo = new TrmnlInstallationRepo();
        const savedId = await installationRepo.upsertSettings(uuid, site_id, mergedJson, pluginSettingId, viewer.id);

        if (!savedId) {
            return NextResponse.json({ error: 'Device no longer available' }, { status: 404 });
        }

        return NextResponse.json({ success: true });
    } catch {
        return NextResponse.json({ error: 'Could not save settings' }, { status: 500 });
    }
}
