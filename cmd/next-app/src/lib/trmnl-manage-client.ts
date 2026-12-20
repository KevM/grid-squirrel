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

export async function loadManageInitialData(params: {
    uuid: string;
    pluginSettingId?: string | null;
    fetchImpl: typeof fetch;
    onRedirect: (loginUrl: string) => void;
    isCancelled?: () => boolean;
}): Promise<ManageInitialLoadResult> {
    const [sitesRes, installRes] = await Promise.all([
        params.fetchImpl('/api/sites', { credentials: 'include' }),
        params.fetchImpl(`/api/trmnl/manage?uuid=${encodeURIComponent(params.uuid)}`, { credentials: 'include' }),
    ]);
    const empty = { redirecting: false, sites: [], installData: null };
    if (params.isCancelled?.()) return empty;
    if (installRes.status === 401 || sitesRes.status === 401) {
        params.onRedirect(buildManageLoginRedirectUrl(params));
        return { ...empty, redirecting: true };
    }
    if (installRes.status === 403) throw new Error('Only the installer with access to this home can manage this display.');
    if (!sitesRes.ok || !installRes.ok) throw new Error('Could not load display settings.');
    const installData = await installRes.json();
    if (!installData?.site_id) throw new Error('This display is not linked to a home.');
    return { redirecting: false, sites: await sitesRes.json(), installData };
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
                isCancelled: () => !active,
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
