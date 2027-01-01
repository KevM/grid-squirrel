import { TokenCryptoError } from '@/lib/token-crypto';
import { logEvent } from '@/lib/observability';
import { isPaused, pausedResponse } from '@/lib/emergency-controls';
import { NextResponse } from 'next/server';
import { TrmnlService } from '@/features/trmnl/server/trmnl-service';
import {
    coercePositiveInt,
    extractTrmnlComponentScreens,
    extractTrmnlCarouselIndex,
    mergeTrmnlComponentScreensIntoInstallationJson
} from '@/features/trmnl/domain/trmnl-component-config';
import { verifyTrmnlToken, VerifiedTrmnlTokenPayload, safeTimingSafeEqual } from '@/features/trmnl/server/trmnl-auth';
import type { TrmnlInstallation } from '@/lib/db';
import { LOOSE_PENDING_MAX_AGE_MS, type LoosePendingClaim } from '@/features/trmnl/server/trmnl-installation-repo';

// plugin_setting_id is a PostgreSQL INTEGER. Reject overflow before any UUID-dependent lookup.
const MAX_PLUGIN_ID = 2_147_483_647;

function ambiguousPending() {
    logEvent('warn', 'trmnl.webhook.ambiguous');
    return NextResponse.json({ error: 'Conflict: Ambiguous pending installation' }, { status: 409 });
}

export async function POST(request: Request) {
    if (await isPaused('trmnl_paused')) return pausedResponse();
    try {
        const body = await request.json();
        const { user } = body;

        const bodyPluginId = coercePositiveInt(user?.plugin_setting_id);
        if (typeof user?.uuid !== 'string' || !user.uuid.trim() ||
            (bodyPluginId !== null && bodyPluginId > MAX_PLUGIN_ID)) {
            logEvent('warn', 'trmnl.webhook.invalid-payload');
            return NextResponse.json({ error: 'Invalid webhook payload' }, { status: 400 });
        }

        // --- SIGNATURE VERIFICATION ---
        const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];

        if (!token) {
            logEvent('warn', 'trmnl.webhook.unsigned');
            return NextResponse.json({ error: 'Unauthorized: Missing token' }, { status: 401 });
        }

        const tokenParts = token.split('.');
        const isJwtFormat = tokenParts.length === 3;

        let payload: VerifiedTrmnlTokenPayload;
        let matchedInstallation: TrmnlInstallation | undefined;
        let looseClaim: LoosePendingClaim | undefined;
        const service = new TrmnlService();

        if (isJwtFormat) {
            // Production: JWT-signed webhook
            try {
                payload = await verifyTrmnlToken(token, user.uuid);
            } catch {
                logEvent('warn', 'trmnl.webhook.verification-failed');
                return NextResponse.json({ error: 'Unauthorized: Invalid token' }, { status: 401 });
            }
        } else {
            // Opaque token: We MUST verify it against a stored access_token in the DB.
            // 1. Check existing installation by uuid
            const existingByUuid = await service.getInstallationByUuid(user.uuid, { includeTokens: true });
            if (existingByUuid) {
                if (existingByUuid.access_token && safeTimingSafeEqual(token, existingByUuid.access_token)) {
                    matchedInstallation = existingByUuid;
                } else {
                    logEvent('warn', 'trmnl.webhook.installation-mismatch');
                    return NextResponse.json({ error: 'Unauthorized: Invalid opaque token' }, { status: 401 });
                }
            }

            // 2. Check pending by plugin_setting_id
            if (!matchedInstallation && bodyPluginId !== null) {
                const pending = await service.getInstallationByPendingPluginId(bodyPluginId, token);
                if (pending === 'ambiguous') return ambiguousPending();
                if (pending) {
                    if (pending === 'mismatch' || !safeTimingSafeEqual(token, pending.access_token)) {
                        logEvent('warn', 'trmnl.webhook.installation-mismatch');
                        return NextResponse.json({ error: 'Unauthorized: Invalid opaque token' }, { status: 401 });
                    }
                    matchedInstallation = pending;
                }
            }

            // 3. A loose row has only its credential to correlate it with this webhook.
            if (!matchedInstallation) {
                const recentLoose = await service.getRecentLoosePendingInstallations(LOOSE_PENDING_MAX_AGE_MS);
                const cutoff = Date.now() - LOOSE_PENDING_MAX_AGE_MS;
                const matches = recentLoose.filter(candidate =>
                    new Date(candidate.created_at).getTime() > cutoff &&
                    candidate.access_token && safeTimingSafeEqual(token, candidate.access_token)
                );
                if (matches.length > 1) return ambiguousPending();
                matchedInstallation = matches[0];
                if (matchedInstallation) looseClaim = { accessToken: token, maxAgeMs: LOOSE_PENDING_MAX_AGE_MS };
            }

            if (!matchedInstallation) {
                logEvent('warn', 'trmnl.webhook.unmatched');
                return NextResponse.json({ error: 'Unauthorized: Invalid opaque token' }, { status: 401 });
            }

            // Marketplace webhooks carry the stored installation credential.
            payload = {
                sub: user.uuid,
                plugin_setting_id: user.plugin_setting_id,
                user: user
            } as VerifiedTrmnlTokenPayload;
        }

        // Verify that the token corresponds to the requested plugin_setting_id
        const tokenPluginId = coercePositiveInt(payload.plugin_setting_id)
            ?? coercePositiveInt(payload.user?.plugin_setting_id);

        if (!tokenPluginId || tokenPluginId > MAX_PLUGIN_ID) {
            logEvent('warn', 'trmnl.webhook.missing-plugin');
            return NextResponse.json({ error: 'Forbidden: Token missing plugin_setting_id' }, { status: 403 });
        }

        if (user.plugin_setting_id !== undefined && tokenPluginId !== bodyPluginId) {
            logEvent('warn', 'trmnl.webhook.plugin-mismatch');
            return NextResponse.json({ error: 'Forbidden: Plugin ID mismatch' }, { status: 403 });
        }

        const claimPendingRow = async (pendingRow: TrmnlInstallation) => {
            const screens = extractTrmnlComponentScreens(pendingRow.json);
            const carouselIndex = extractTrmnlCarouselIndex(pendingRow.json, screens.length);
            const mergedInstallationJson = mergeTrmnlComponentScreensIntoInstallationJson(
                user,
                screens,
                carouselIndex
            );
            const claimed = await service.claimPendingInstallationById(
                pendingRow.id,
                user.uuid,
                tokenPluginId,
                mergedInstallationJson,
                looseClaim
            );

            if (!claimed) {
                const current = await service.getInstallationById(pendingRow.id);
                if (current && current.uuid === user.uuid &&
                    (current.plugin_setting_id === null || current.plugin_setting_id === tokenPluginId) &&
                    (isJwtFormat || safeTimingSafeEqual(token, current.access_token))) {
                    logEvent('info', 'trmnl.webhook.retry');
                    return NextResponse.json({ success: true });
                }
                logEvent('warn', 'trmnl.webhook.claim-conflict');
                return NextResponse.json({ error: 'Conflict: Pending installation already claimed' }, { status: 409 });
            }

            return null;
        };

        const updateExistingRow = async (existingRow: TrmnlInstallation) => {
            const screens = extractTrmnlComponentScreens(existingRow.json);
            const carouselIndex = extractTrmnlCarouselIndex(existingRow.json, screens.length);
            const mergedInstallationJson = mergeTrmnlComponentScreensIntoInstallationJson(
                user,
                screens,
                carouselIndex
            );
            const updated = await service.updateWebhookMetadata(
                existingRow.id,
                user.uuid,
                existingRow.site_id,
                tokenPluginId,
                mergedInstallationJson
            );
            if (!updated) {
                logEvent('warn', 'trmnl.webhook.update-conflict');
                return NextResponse.json(
                    { error: 'Conflict: Installation was modified or removed concurrently' },
                    { status: 409 }
                );
            }
            return null;
        };

        if (matchedInstallation) {
            // Opaque token: carry the exact authenticated row through to the write.
            if (matchedInstallation.uuid === user.uuid) {
                const conflict = await updateExistingRow(matchedInstallation);
                if (conflict) return conflict;
            } else if (matchedInstallation.uuid === null) {
                const conflictOrRetry = await claimPendingRow(matchedInstallation);
                if (conflictOrRetry) return conflictOrRetry;
            } else {
                logEvent('warn', 'trmnl.webhook.device-conflict');
                return NextResponse.json({ error: 'Conflict: Installation already claimed by another device' }, { status: 409 });
            }
        } else {
            // Signed JWT webhook: match by verified UUID or verified plugin_setting_id.
            // Never claim a loose pending row (NULL uuid, NULL plugin_setting_id) without correlation.
            const existing = await service.getInstallationByUuid(user.uuid);
            if (existing) {
                const conflict = await updateExistingRow(existing);
                if (conflict) return conflict;
            } else {
                const pending = await service.getInstallationByPendingPluginId(tokenPluginId);
                if (pending === 'ambiguous') return ambiguousPending();
                if (pending && pending !== 'mismatch' && pending.plugin_setting_id_verified === true) {
                    const conflictOrRetry = await claimPendingRow(pending);
                    if (conflictOrRetry) return conflictOrRetry;
                } else {
                    logEvent('warn', 'trmnl.webhook.ignored');
                    return NextResponse.json({ success: true });
                }
            }
        }

        logEvent('info', 'trmnl.webhook.accepted');
        return NextResponse.json({ success: true });
    } catch (error) {
        // A credential read failure must not identify which UUID or pending ID exists.
        if (error instanceof TokenCryptoError) {
            logEvent('error', 'trmnl.webhook.credential-unreadable');
            return NextResponse.json({ error: 'Unauthorized: Invalid opaque token' }, { status: 401 });
        }
        logEvent('error', 'trmnl.webhook.failed');
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
