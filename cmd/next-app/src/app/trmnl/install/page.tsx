'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

import { PageBreadcrumbs } from '@/components/PageBreadcrumbs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { ErrorPanel, LoadingPanel } from '@/components/ui/AsyncState';
import { Button } from '@/components/ui/Button';
import { Select, Label } from '@/components/ui/Form';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';

function InstallContent() {
    const searchParams = useSearchParams();
    const code = searchParams.get('code');
    const installationCallbackUrl = searchParams.get('installation_callback_url');

    // detailed_install_url has the uuid in it usually, but we also look for uuid or installation_uuid
    let installationUuid = searchParams.get('installation_uuid') || searchParams.get('uuid');

    // Fallback: extract from callback URL if present
    if (!installationUuid && installationCallbackUrl) {
        const match = installationCallbackUrl.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        if (match) {
            installationUuid = match[0];
        }
    }

    const [sites, setSites] = useState<{ id: string, name: string }[]>([]);
    const [selectedSite, setSelectedSite] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const submitting = useRef(false);
    const [status, setStatus] = useState<'idle' | 'connecting' | 'complete'>('idle');
    const connecting = status === 'connecting';
    const homeName = sites.find(site => site.id === selectedSite)?.name || 'your home';

    const performSetup = async (
        siteId: string,
        authCode: string,
        callbackUrl: string | null,
        uuid: string | null,
    ) => {
        // Guard repeated clicks before React renders the disabled controls.
        if (submitting.current) return;
        submitting.current = true;
        setStatus('connecting');
        setError('');
        const pluginSettingId = callbackUrl?.match(/\/plugin_settings\/(\d+)/)?.[1] ?? null;
        try {
            const res = await fetch('/api/trmnl/setup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    code: authCode,
                    site_id: siteId,
                    uuid,
                    plugin_setting_id: pluginSettingId,
                }),
            });

            if (!res.ok) throw new Error(await res.text());

            // Redirect back to Trmnl
            if (callbackUrl) {
                window.location.href = callbackUrl;
            } else {
                setStatus('complete');
            }
        } catch {
            submitting.current = false;
            setError('Couldn’t connect to TRMNL. Try again.');
            setLoading(false);
            setStatus('idle');
        }
    };

    // Effect to handle initial data load and auto-connection
    useEffect(() => {
        if (!code) return; // Wait for code

        let redirecting = false;

        // 1. Fetch sites
        fetch('/api/sites', { credentials: 'include' })
            .then(async res => {
                if (res.status === 401) {
                    redirecting = true;
                    // Construct callback URL with all current parameters
                    const currentSearch = window.location.search;
                    const callbackUrl = encodeURIComponent(`/trmnl/install${currentSearch}`);
                    // OAuth starts in a route handler; use document navigation to avoid RSC retries.
                    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                    window.location.assign(`/login?callback=${callbackUrl}`);
                    return null;
                }
                if (!res.ok) throw new Error('Failed to load sites');
                const sites = await res.json();
                if (!Array.isArray(sites) || !sites.every(site =>
                    typeof site?.id === 'string' && site.id && typeof site.name === 'string'
                )) throw new Error('Invalid sites response');
                return sites;
            })
            .then(data => {
                if (!data) return; // Handled redirect or error

                setSites(data);
                if (data.length > 0) {
                    const firstSiteId = data[0].id;
                    setSelectedSite(firstSiteId);

                    // Auto-connect if only one site
                    if (data.length === 1) {
                        void performSetup(firstSiteId, code, installationCallbackUrl, installationUuid);
                    } else if (!redirecting) {
                        setLoading(false);
                    }
                } else if (!redirecting) {
                    setLoading(false);
                }
            })
            .catch(() => {
                setError('Failed to load sites');
                setLoading(false);
            });
    }, [code, installationCallbackUrl, installationUuid]); // Only run once on mount (with code)

    if (status === 'complete') {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <Alert variant="success">Setup complete. You can close this window.</Alert>
            </PageShell>
        );
    }

    if (loading) {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <LoadingPanel
                    title="Connecting to Trmnl..."
                    description={connecting ? `Linking to ${homeName}` : undefined}
                />
            </PageShell>
        );
    }

    if (error && sites.length === 0) {
        return (
            <PageShell maxWidth="md" className="pt-10">
                <ErrorPanel title="Error" message={error} />
            </PageShell>
        );
    }

    return (
        <PageShell maxWidth="2xl" className="space-y-6">
            <PageBreadcrumbs items={[
                { label: 'Install' },
            ]} />

            <PageHeader title="Connect to Trmnl" titleTag="h1" density="compact" />

            <SectionCard>
                {sites.length > 1 ? (
                    <div className="mb-6 space-y-2">
                        <Label htmlFor="trmnl-site-select">Select Site to Display</Label>
                        <Select
                            id="trmnl-site-select"
                            disabled={connecting}
                            value={selectedSite}
                            onChange={(e) => setSelectedSite(e.target.value)}
                        >
                            {sites.map((site) => (
                                <option key={site.id} value={site.id}>{site.name}</option>
                            ))}
                        </Select>
                    </div>
                ) : sites.length === 1 ? (
                    <div className="mb-6">
                        <p className="mb-1 text-sm font-medium text-gray-500 dark:text-gray-400">Link to Site:</p>
                        <p className="text-lg font-bold text-gray-900 dark:text-white">{sites[0].name}</p>
                    </div>
                ) : (
                    <div className="mb-6">
                        <Alert variant="warning">
                            <AlertTitle>No Energy Sites Found</AlertTitle>
                            <AlertDescription>
                                We couldn&apos;t find any compatible energy sites associated with your account.
                            </AlertDescription>
                        </Alert>
                    </div>
                )}

                {error && <Alert variant="danger" className="mb-4">{error}</Alert>}
                <div className="flex flex-col gap-4 sm:flex-row">
                    <Button
                        onClick={() => {
                            if (code) void performSetup(selectedSite, code, installationCallbackUrl, installationUuid);
                        }}
                        disabled={connecting || !selectedSite || !code}
                        className="flex-1"
                    >
                        {connecting ? `Connecting to ${homeName}…` : 'Connect'}
                    </Button>

                    <a
                        tabIndex={0}
                        href="https://trmnl.com/plugin_settings/new?keyname=powerwall_energy_usage"
                        target="_blank"
                        rel="noreferrer"
                        className="flex-1"
                    >
                        <Button renderAs="span" variant="secondary" className="w-full">
                            Back to Trmnl
                        </Button>
                    </a>
                </div>
            </SectionCard>
        </PageShell>
    );
}

export default function Page() {
    return (
        <Suspense fallback={(
            <PageShell maxWidth="md" className="pt-10">
                <LoadingPanel title="Loading..." />
            </PageShell>
        )}>
            <InstallContent />
        </Suspense>
    );
}
