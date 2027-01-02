import { errorFields, logEvent } from '../observability';
import { LEGACY_TESLA_APP, parseTeslaAppId, type TeslaAppId } from '../tesla-apps';
import type { TeslaClient } from '../tesla-client';
import { createTeslaClientForUser } from '../tesla-client-factory';
import { requiresTeslaReconnect } from '../tesla-refresh-outcome';
import * as accountOps from '../user-repo';

export type TeslaConnectionView =
    | { state: 'connected'; fullName: string | null; email: string | null; photoUrl: string | null; app: TeslaAppId }
    | { state: 'unreachable' }
    | { state: 'not_connected' };

interface ConnectionDependencies {
    rememberName?: typeof accountOps['rememberMemberName'];
    gateState?: typeof accountOps['getGateState'];
    client?: (id: string) => Promise<Pick<TeslaClient, 'getUserInfo'> | null>;
    connectionClient?: (id: string) => Promise<TeslaAppId>;
}

// Match the profile image policy in next.config.ts so a bad URL falls back to the initial.
function profilePhoto(value?: string | null): string | null {
    if (!value) return null;
    const url = URL.parse(value);
    return url?.origin === 'https://vehicle-files.prd.usw2.vn.cloud.tesla.com'
        && url.pathname.startsWith('/profile_images/') && !url.username && !url.password
        ? url.href : null;
}

export async function loadTeslaConnection(userId: string, {
    rememberName = (id, name) => accountOps.rememberMemberName(id, name),
    gateState = id => accountOps.getGateState(id),
    client = createTeslaClientForUser,
    connectionClient = async id => parseTeslaAppId(await accountOps.getConnectionClient(id)) ?? LEGACY_TESLA_APP,
}: ConnectionDependencies = {}): Promise<TeslaConnectionView> {
    const gate = await gateState(userId);
    if (!gate?.has_refresh_token) return { state: 'not_connected' };
    if (requiresTeslaReconnect(gate)) return { state: 'unreachable' };

    try {
        const tesla = await client(userId);
        if (!tesla) return { state: 'unreachable' };
        const [profile, app] = await Promise.all([tesla.getUserInfo(), connectionClient(userId)]);
        const name = profile.full_name?.trim();
        if (name && !name.includes('@')) {
            // A missing display name must not prevent the account page from loading.
            await rememberName(userId, name).catch(() => logEvent('warn', 'account.member_name.failed', {}));
        }
        return {
            state: 'connected',
            fullName: profile.full_name ?? null,
            email: profile.email ?? null,
            photoUrl: profilePhoto(profile.profile_image_url),
            app,
        };
    } catch (error) {
        logEvent('warn', 'account.tesla.profile_failed', errorFields(error));
        return { state: 'unreachable' };
    }
}
