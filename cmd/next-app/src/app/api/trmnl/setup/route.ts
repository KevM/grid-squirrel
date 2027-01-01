import { isCrossOriginRequest } from '@/lib/request-security';
import { errorFields, logEvent } from '@/lib/observability';
import { isPaused, pausedResponse } from '@/lib/emergency-controls';
import { NextResponse } from 'next/server';
import { TrmnlPluginConflictError } from '@/features/trmnl/server/trmnl-installation-repo';
import { TrmnlService } from '@/features/trmnl/server/trmnl-service';
import { getAuthorizedSiteIds, getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { SiteRepo } from '@/lib/site-repo';
import { withRequestContext } from '@/lib/request-context';
import {
    buildDefaultTrmnlComponentScreens,
    coercePositiveInt,
    mergeTrmnlComponentScreensIntoInstallationJson
} from '@/features/trmnl/domain/trmnl-component-config';

function pluginConflict() {
    logEvent('warn', 'trmnl.setup.plugin-conflict');
    return NextResponse.json({ error: 'TRMNL installation conflict' }, { status: 409 });
}

export async function POST(request: Request) {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    return withRequestContext(async () => {
        try {
        if (isCrossOriginRequest(request)) {
            logEvent('warn', 'trmnl.setup.cross-origin');
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        const body = await request.json();
        const { code, site_id, uuid } = body;
        const pluginSettingId = coercePositiveInt(body.plugin_setting_id);

        if (typeof code !== 'string' || !code.trim() || !site_id) {
            return NextResponse.json({ error: 'Missing code or site_id' }, { status: 400 });
        }

        // Keep the JWT audience configured before accepting a new installation.
        if (!process.env.TRMNL_CLIENT_ID?.trim()) {
            return NextResponse.json({ error: 'Server misconfigured: Missing TRMNL client ID' }, { status: 500 });
        }

        if (!await verifySiteAccess(site_id) || !(await getAuthorizedSiteIds()).includes(site_id)) {
            logEvent('warn', 'trmnl.setup.site-denied');
            return NextResponse.json({ error: 'Unauthorized access to site' }, { status: 403 });
        }
        const installer = await getCurrentUser();
        if (!installer) return NextResponse.json({ error: 'Sign in to connect a TRMNL device' }, { status: 401 });

        const repo = new SiteRepo();
        const site = await repo.getSite(site_id);
        if (!site) {
            logEvent('warn', 'trmnl.setup.site-missing');
            return NextResponse.json({ error: 'Site not found' }, { status: 404 });
        }

        // Save installation
        const service = new TrmnlService();
        const defaultInstallationJson = mergeTrmnlComponentScreensIntoInstallationJson(
            null,
            buildDefaultTrmnlComponentScreens()
        );

        const tokenData = await service.exchangeCodeForToken(code);
        const accessToken = tokenData.access_token;
        if (typeof accessToken !== 'string' || !accessToken.trim()) throw new Error('Missing installation token');
        const bodyUuid = typeof uuid === 'string' && uuid.trim() ? uuid.trim() : null;

        // Resolve device UUID and plugin_setting_id from provider credentials; treat body fields as hints only.
        let providerUuid: string | null = null;
        let providerPluginSettingId: number | null = null;
        const tokenObj = tokenData as {
            access_token: string;
            user_uuid?: string;
            uuid?: string;
            plugin_setting_id?: unknown;
            user?: { uuid?: string; plugin_setting_id?: unknown };
        };

        // 1. Check if UUID / plugin_setting_id are in the OAuth response directly
        if (tokenObj.user_uuid) providerUuid = tokenObj.user_uuid;
        else if (tokenObj.uuid) providerUuid = tokenObj.uuid;
        else if (tokenObj.user && tokenObj.user.uuid) providerUuid = tokenObj.user.uuid;
        providerPluginSettingId = coercePositiveInt(tokenObj.plugin_setting_id)
            ?? coercePositiveInt(tokenObj.user?.plugin_setting_id);


        // 2. Try to extract UUID / plugin_setting_id from JWT
        if (!providerUuid || providerPluginSettingId === null) {
            try {
                const parts = accessToken.split('.');
                if (parts.length === 3) {
                    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as {
                        user_uuid?: string;
                        plugin_setting_id?: unknown;
                        user?: { plugin_setting_id?: unknown };
                    };
                    if (!providerUuid && payload.user_uuid) {
                        providerUuid = payload.user_uuid;
                    }
                    if (providerPluginSettingId === null) {
                        providerPluginSettingId = coercePositiveInt(payload.plugin_setting_id)
                            ?? coercePositiveInt(payload.user?.plugin_setting_id);
                    }
                }
            } catch {
                // Opaque credentials are matched by the installation webhook.
            }
        }

        if (providerPluginSettingId !== null && pluginSettingId !== null && providerPluginSettingId !== pluginSettingId) {
            logEvent('warn', 'trmnl.setup.plugin-mismatch');
            return NextResponse.json({ error: 'Plugin setting ID mismatch' }, { status: 403 });
        }

        if (!providerUuid) {
            // Only persist provider-verified plugin_setting_id on pending rows; never trust
            // unverified browser hints when UUID discovery fails, or a signed webhook for
            // another household's plugin_setting_id could claim this pending row.
            if (providerPluginSettingId !== null) {
                const pendingId = await service.createInstallation(
                    site_id,
                    null,
                    providerPluginSettingId,
                    defaultInstallationJson,
                    accessToken,
                    installer.id,
                    { pluginSettingIdVerified: true }
                );
                if (pendingId === null) return pluginConflict();
                logEvent('info', 'trmnl.setup.pending-verified');
                return NextResponse.json({ success: true, status: 'pending_webhook' });
            }

            // FALLBACK: Loose Linking
            // We save a "Pending" record with NO IDs, just the Site ID and Token.
            await service.createInstallation(site_id, null, null, defaultInstallationJson, accessToken, installer.id);
            logEvent('info', 'trmnl.setup.pending');
            return NextResponse.json({ success: true, status: 'pending_loose' });
        }

        if (bodyUuid && bodyUuid !== providerUuid) {
            logEvent('warn', 'trmnl.setup.device-mismatch');
            return NextResponse.json({ error: 'Device UUID mismatch' }, { status: 403 });
        }

        const existing = await service.getInstallationByUuid(providerUuid);
        if (existing && existing.installed_by_user_id !== installer.id) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
        }
        if (existing && existing.site_id !== site_id) {
            const ownsExistingSite = await verifySiteAccess(existing.site_id);
            if (!ownsExistingSite) {
                logEvent('warn', 'trmnl.setup.reassignment-denied');
                return NextResponse.json({ error: 'Unauthorized: Device is already linked to another site' }, { status: 403 });
            }
        }

        const allowedExistingSiteIds = await getAuthorizedSiteIds();

        // Create/Update installation with Site ID and verified provider UUID,
        // enforcing existing-site ownership atomically at the write.
        const savedId = await service.createInstallation(
            site_id,
            providerUuid,
            providerPluginSettingId,
            defaultInstallationJson,
            accessToken,
            installer.id,
            { allowedExistingSiteIds }
        );

        if (savedId === null) {
            return NextResponse.json({ error: 'Unauthorized: Device is already linked to another site' }, { status: 403 });
        }

        return NextResponse.json({ success: true });
        } catch (error) {
            if (error instanceof TrmnlPluginConflictError) return pluginConflict();
            logEvent('error', 'trmnl.setup.failed', errorFields(error));
            return NextResponse.json({ error: 'Unable to set up TRMNL.' }, { status: 500 });
        }
    });
}
