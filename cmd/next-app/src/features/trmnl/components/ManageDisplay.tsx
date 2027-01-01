'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { siteSettingsHref } from '@/lib/site-settings';
import { ErrorPanel, LoadingPanel } from '@/components/ui/AsyncState';
import { Button } from '@/components/ui/Button';
import { PageShell } from '@/components/ui/PageShell';
import { coercePositiveInt, normalizeTrmnlComponentScreens } from '../domain/trmnl-component-config';
import { ScreenEditor } from './ScreenEditor';
import {
    createManageLaunchController,
    ManageAccessError,
    stripManageCredentialsFromUrl,
    type ManageInitialLoadResult,
} from './trmnl-manage-client';

export function ManageDisplay({ uuid, pluginSettingIdParam }: {
    uuid: string | null;
    pluginSettingIdParam: string | null;
}) {
    const [launchController] = useState(createManageLaunchController);
    const [display, setDisplay] = useState<ManageInitialLoadResult>();
    const [sites, setSites] = useState<ManageInitialLoadResult['sites']>([]);
    const [error, setError] = useState<string>(uuid ? '' : 'Open Configure from the TRMNL plugin, or open Screens from Settings → Connections.');
    useEffect(() => {
        launchController.setActive(true);
        return () => {
            launchController.setActive(false);
        };
    }, [launchController]);

    useEffect(() => {
        if (!uuid) return;

        const controller = launchController;
        const loadEntry = controller.launch({
            uuid,
            pluginSettingId: pluginSettingIdParam,
            fetchImpl: fetch,
            onBeforeStart: () => {
                if (typeof window !== 'undefined') {
                    stripManageCredentialsFromUrl(window.location.href, (nextUrl) => {
                        window.history.replaceState(null, '', nextUrl);
                    });
                }
            },
            onRedirect: (loginUrl) => {
                window.location.assign(loginUrl);
            },
        });

        let cancelled = false;

        const fetchData = async () => {
            try {
                const result = await loadEntry.promise;
                if (cancelled || !controller.isActive()) return;
                if (result.redirecting || loadEntry.redirected) return;

                setDisplay(result);
            } catch (cause) {
                if (cancelled) return;
                if (cause instanceof ManageAccessError) {
                    setSites(cause.sites);
                    setError(cause.message);
                } else {
                    setError('Could not load display settings.');
                }
            }
        };

        fetchData();
        return () => {
            cancelled = true;
        };
    }, [uuid, pluginSettingIdParam, launchController]);

    if (!error && !display) {
        return (
            <PageShell maxWidth="7xl" className="px-4 py-6 md:px-8 lg:px-16">
                <LoadingPanel
                    title="Loading TRMNL connection"
                    description="Loading your screens."
                />
            </PageShell>
        );
    }
    if (error || !uuid || !display?.installData) {
        return (
            <PageShell maxWidth="7xl" className="px-4 py-6 md:px-8 lg:px-16">
                <ErrorPanel
                    title="Couldn’t open TRMNL settings"
                    message={error}
                    action={
                        <div className="flex flex-wrap items-center gap-3">
                            {uuid && <Button onClick={() => window.location.reload()}>Try again</Button>}
                            <Link tabIndex={0} href="/trmnl/recover">
                                <Button renderAs="span" variant="outline">Restore a display</Button>
                            </Link>
                            {sites.map(site => (
                                <Link tabIndex={0} key={site.id} href={siteSettingsHref(site.id, 'connections')}>
                                    {site.name} · Connections
                                </Link>
                            ))}
                        </div>
                    }
                />
            </PageShell>
        );
    }

    const install = display.installData;
    return (
        <ScreenEditor
            uuid={uuid}
            sites={display.sites}
            initialSite={install.site_id || display.sites[0]?.id || ''}
            pluginSettingId={install.plugin_setting_id || coercePositiveInt(pluginSettingIdParam)}
            initialScreens={normalizeTrmnlComponentScreens(install.component_screens)}
        />
    );
}
