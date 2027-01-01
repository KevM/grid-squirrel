import { numberScreens } from '../domain/screen-order';
import type { TrmnlComponentScreen } from '../domain/trmnl-component-config';

export interface ManageInitialLoadResult {
    redirecting: boolean;
    sites: { id: string; name: string; utility: string }[];
    installData: {
        site_id?: string | null;
        plugin_setting_id?: number | null;
        component_screens?: unknown;
    } | null;
}

/**
 * Removes reusable TRMNL credentials and one-time handoff IDs from the visible browser URL.
 */
export function stripManageCredentialsFromUrl(
    currentHref: string,
    replaceState: (nextUrl: string) => void
): boolean {
    const currentUrl = new URL(currentHref);
    if (
        !currentUrl.searchParams.has('token')
        && !currentUrl.searchParams.has('jwt')
        && !currentUrl.searchParams.has('handoff')
    ) {
        return false;
    }
    currentUrl.searchParams.delete('token');
    currentUrl.searchParams.delete('jwt');
    currentUrl.searchParams.delete('handoff');
    const nextSearch = currentUrl.searchParams.toString();
    replaceState(`${currentUrl.pathname}${nextSearch ? `?${nextSearch}` : ''}${currentUrl.hash}`);
    return true;
}

export function buildManageLoginRedirectUrl(params: {
    uuid: string;
    pluginSettingId?: string | null;
}): string {
    const callbackParams = new URLSearchParams({ uuid: params.uuid });
    if (params.pluginSettingId) {
        callbackParams.set('plugin_setting_id', params.pluginSettingId);
    }
    const callbackUrl = encodeURIComponent(`/trmnl/manage?${callbackParams.toString()}`);
    return `/login?callback=${callbackUrl}`;
}

export class ManageAccessError extends Error {
    constructor(readonly sites: ManageInitialLoadResult['sites']) {
        super('Only the installer with access to this home can manage the display. If you just set it up, try again in a minute. If your display shows a setup code, choose Restore a display.');
    }
}

export async function loadManageInitialData(params: {
    uuid: string;
    pluginSettingId?: string | null;
    fetchImpl: typeof fetch;
    onRedirect: (loginUrl: string) => void;
    isCancelled?: () => boolean;
}): Promise<ManageInitialLoadResult> {
    // Calling params.fetchImpl() binds the options object as this, which Window.fetch rejects.
    const { fetchImpl } = params;
    const readDisplay = () => fetchImpl(
        `/api/trmnl/manage?uuid=${encodeURIComponent(params.uuid)}`, { credentials: 'include' }
    );
    const [sitesRes, firstRead] = await Promise.all([
        fetchImpl('/api/sites', { credentials: 'include' }),
        readDisplay(),
    ]);
    const empty = { redirecting: false, sites: [], installData: null };
    let installRes = firstRead;
    let sites: ManageInitialLoadResult['sites'] = [];
    if (sitesRes.ok && installRes.status === 403) {
        sites = await sitesRes.json();
        if (params.isCancelled?.()) return empty;
        // Without a connected home, retrying can't help. This page offers Reconnect Tesla, then reinstalling.
        if (sites.length === 0) {
            params.onRedirect('/trmnl/recover');
            return { ...empty, redirecting: true };
        }
    }
    // Configure can beat the webhook. Missing and inaccessible UUIDs deliberately
    // look alike. Retry only the protected read, never setup or a pending claim.
    for (const delay of [1000, 3000, 6000]) {
        if (!sitesRes.ok || installRes.status !== 403 || params.isCancelled?.()) break;
        await new Promise(resolve => setTimeout(resolve, delay));
        if (params.isCancelled?.()) return empty;
        installRes = await readDisplay();
    }
    if (params.isCancelled?.()) return empty;
    if (installRes.status === 401 || sitesRes.status === 401) {
        params.onRedirect(buildManageLoginRedirectUrl(params));
        return { ...empty, redirecting: true };
    }
    if (installRes.status === 403) throw new ManageAccessError(sites);
    if (!sitesRes.ok || !installRes.ok) throw new Error('Could not load display settings.');
    const installData = await installRes.json();
    if (!installData?.site_id) throw new Error('This display is not linked to a home.');
    return { redirecting: false, sites: firstRead.status === 403 ? sites : await sitesRes.json(), installData };
}

export interface ManageLaunchEntry {
    uuid: string;
    pluginSettingId: string | null;
    redirected: boolean;
    promise: Promise<ManageInitialLoadResult>;
}

export function createManageLaunchController() {
    let active = true;
    let inFlight: ManageLaunchEntry | null = null;

    return {
        setActive(nextActive: boolean) {
            active = nextActive;
        },
        isActive() {
            return active;
        },
        launch(params: {
            uuid: string;
            pluginSettingId: string | null;
            fetchImpl: typeof fetch;
            onBeforeStart?: () => void;
            onRedirect: (loginUrl: string) => void;
        }): ManageLaunchEntry {
            if (inFlight && inFlight.uuid === params.uuid) {
                return inFlight;
            }
            params.onBeforeStart?.();
            const entry: ManageLaunchEntry = {
                uuid: params.uuid,
                pluginSettingId: params.pluginSettingId,
                redirected: false,
                promise: Promise.resolve({ redirecting: false, sites: [], installData: null }),
            };
            entry.promise = loadManageInitialData({
                uuid: params.uuid,
                pluginSettingId: params.pluginSettingId,
                fetchImpl: params.fetchImpl,
                isCancelled: () => !active || inFlight !== entry,
                onRedirect: (loginUrl) => {
                    if (!active) return;
                    entry.redirected = true;
                    params.onRedirect(loginUrl);
                },
            });
            inFlight = entry;
            return entry;
        },
    };
}

export async function saveScreens(
    uuid: string, pluginSettingId: number | null, selectedSite: string, componentScreens: TrmnlComponentScreen[],
) {
    const res = await fetch('/api/trmnl/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            uuid,
            site_id: selectedSite,
            plugin_setting_id: pluginSettingId,
            component_screens: numberScreens(componentScreens)
        })
    });

    return res.status;
}
